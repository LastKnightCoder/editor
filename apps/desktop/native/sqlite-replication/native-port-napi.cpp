namespace TauSync {

struct Conflict { int type; std::string table; };

int AbortConflict(void* context, int type, sqlite3_changeset_iter* iterator) {
	auto* conflicts = static_cast<std::vector<Conflict>*>(context);
	const char* table = nullptr;
	int columns = 0, operation = 0, indirect = 0;
	if (type != SQLITE_CHANGESET_FOREIGN_KEY) sqlite3changeset_op(iterator, &table, &columns, &operation, &indirect);
	conflicts->push_back({type, table ? table : ""});
	return SQLITE_CHANGESET_ABORT;
}

Napi::Value Fail(Napi::Env env, Database* db, int status) {
	Database::ThrowSqliteError(env, db->GetAddon(), sqlite3_errstr(status), status);
	return env.Undefined();
}

Napi::Value Value(Napi::Env env, sqlite3_value* value) {
	return value ? Data::GetValueJS(env, value, true) : env.Undefined();
}

int Inspect(Napi::Env env, const void* bytes, int length, Napi::Array rows) {
	sqlite3_changeset_iter* iterator = nullptr;
	int status = sqlite3changeset_start(&iterator, length, const_cast<void*>(bytes));
	if (status != SQLITE_OK) return status;
	uint32_t row_index = 0;
	while ((status = sqlite3changeset_next(iterator)) == SQLITE_ROW) {
		Napi::HandleScope scope(env);
		const char* table = nullptr;
		int columns = 0, operation = 0, indirect = 0;
		unsigned char* primary_key = nullptr;
		int pk_columns = 0;
		status = sqlite3changeset_op(iterator, &table, &columns, &operation, &indirect);
		if (status != SQLITE_OK) break;
		status = sqlite3changeset_pk(iterator, &primary_key, &pk_columns);
		if (status != SQLITE_OK) break;
		auto row = Napi::Object::New(env);
		auto old_values = Napi::Array::New(env, columns);
		auto new_values = Napi::Array::New(env, columns);
		auto keys = Napi::Array::New(env, columns);
		for (int column = 0; column < columns; ++column) {
			sqlite3_value* before = nullptr;
			sqlite3_value* after = nullptr;
			if (operation != SQLITE_INSERT) status = sqlite3changeset_old(iterator, column, &before);
			if (status != SQLITE_OK) break;
			if (operation != SQLITE_DELETE) status = sqlite3changeset_new(iterator, column, &after);
			if (status != SQLITE_OK) break;
			old_values.Set(column, Value(env, before));
			new_values.Set(column, Value(env, after));
			keys.Set(column, Napi::Boolean::New(env, primary_key[column] != 0));
		}
		if (status != SQLITE_OK) break;
		row.Set("table", StringFromUtf8(env, table, -1));
		row.Set("operation", Napi::String::New(env, operation == SQLITE_INSERT ? "insert" : operation == SQLITE_DELETE ? "delete" : "update"));
		row.Set("indirect", Napi::Boolean::New(env, indirect != 0));
		row.Set("primaryKey", keys);
		row.Set("oldValues", old_values);
		row.Set("newValues", new_values);
		rows.Set(row_index++, row);
	}
	int final_status = sqlite3changeset_finalize(iterator);
	return status == SQLITE_DONE ? final_status : status;
}

}

int Database::TauAuthorize(void* context, int action, const char* table, const char*, const char* schema, const char*) {
	auto* db = static_cast<Database*>(context);
	if (action == SQLITE_READ && table) {
		auto record = [&](const char* database) {
			std::string key = std::string(database) + "." + table;
			db->tau_preparing_reads.insert(key);
			if (db->tau_read_scope) db->tau_scope_reads.insert(key);
		};
		if (schema) record(schema);
		else {
			// Unqualified COUNT(*) may omit the database name; retain every possible dependency.
			for (int index = 0;; ++index) {
				const char* name = sqlite3_db_name(db->db_handle, index);
				if (!name) break;
				record(name);
			}
		}
	}
	return SQLITE_OK;
}

void Database::TauInitialize() {
	// The connection factory owns authorizer composition and installs tracking before statements are prepared.
	sqlite3_set_authorizer(db_handle, TauAuthorize, this);
}

int Database::TauCommit(void* context) {
	auto* db = static_cast<Database*>(context);
	if (db->tau_commit_wake) uv_async_send(db->tau_commit_wake);
	return 0;
}

void Database::TauRollback(void* context) { TauCommit(context); }

NODE_METHOD(Database::JS_tauSync) {
	UseIsolate;
	REQUIRE_ARGUMENT_STRING(first, Napi::String command);
	UNWRAP_OR_RETURN(Database, db, info.This());
	REQUIRE_DATABASE_OPEN(db->GetState());
	REQUIRE_DATABASE_NOT_BUSY(db->GetState());
	REQUIRE_DATABASE_NO_ITERATORS_UNLESS_UNSAFE(db->GetState());
	std::string action = command.Utf8Value();
	if (action == "watchCommit") {
		if (!info[1].IsFunction()) return ThrowTypeError(env, "Commit observer must be a function");
		if (db->tau_commit_wake) return ThrowTypeError(env, "A commit observer is already installed");
		uv_loop_t* loop = nullptr;
		if (napi_get_uv_event_loop(env, &loop) != napi_ok || !loop) return ThrowTypeError(env, "Commit observer event loop is unavailable");
		auto* wake = new uv_async_t;
		int status = uv_async_init(loop, wake, [](uv_async_t* handle) {
			auto* owner = static_cast<Database*>(handle->data);
			if (!owner || !owner->open || !sqlite3_get_autocommit(owner->db_handle)) return;
			Napi::HandleScope scope(owner->Env());
			auto listener = owner->tau_commit_listener.Value();
			if (listener.IsFunction()) listener.Call({});
		});
		if (status != 0) { delete wake; return ThrowTypeError(env, "Commit observer could not be initialized"); }
		wake->data = db;
		db->tau_commit_wake = wake;
		db->tau_commit_listener.Reset(info[1].As<Napi::Function>(), 0);
		uv_unref(reinterpret_cast<uv_handle_t*>(wake));
		sqlite3_commit_hook(db->db_handle, TauCommit, db);
		sqlite3_rollback_hook(db->db_handle, TauRollback, db);
		return env.Undefined();
	}
	if (action == "start" || action == "startDelta") {
		sqlite3_session*& session = action == "start" ? db->tau_session : db->tau_delta;
		if (session) return ThrowTypeError(env, "A capture session is already active");
		if (!info[1].IsArray()) return ThrowTypeError(env, "Capture tables must be an array");
		auto tables = info[1].As<Napi::Array>();
		std::vector<std::string> names;
		for (uint32_t index = 0; index < tables.Length(); ++index) {
			auto value = tables.Get(index);
			if (!value.IsString()) return ThrowTypeError(env, "Capture table names must be strings");
			std::string name = value.As<Napi::String>().Utf8Value();
			if (name.empty() || name.find('\0') != std::string::npos) return ThrowTypeError(env, "Invalid capture table name");
			names.push_back(name);
		}
		int status = sqlite3session_create(db->db_handle, "main", &session);
		for (const auto& name : names) {
			if (status != SQLITE_OK) break;
			status = sqlite3session_attach(session, name.c_str());
		}
		if (status != SQLITE_OK) { if (session) sqlite3session_delete(session); session = nullptr; return TauSync::Fail(env, db, status); }
		return env.Undefined();
	}
	if (action == "stop" || action == "stopDelta") {
		sqlite3_session*& session = action == "stop" ? db->tau_session : db->tau_delta;
		if (session) sqlite3session_delete(session);
		session = nullptr;
		return env.Undefined();
	}
	if (action == "take" || action == "takeDelta") {
		sqlite3_session* session = action == "take" ? db->tau_session : db->tau_delta;
		if (!session) return ThrowTypeError(env, "No capture session is active");
		int length = 0;
		void* bytes = nullptr;
		int status = sqlite3session_changeset(session, &length, &bytes);
		if (status != SQLITE_OK) return TauSync::Fail(env, db, status);
		auto result = Napi::Buffer<char>::Copy(env, length ? static_cast<const char*>(bytes) : "", length);
		sqlite3_free(bytes);
		return result;
	}
	if (action == "diff") {
		if (!info[1].IsObject()) return ThrowTypeError(env, "Diff requires a snapshot and tables");
		auto request = info[1].As<Napi::Object>();
		if (!request.Get("before").IsBuffer() || !request.Get("tables").IsArray()) return ThrowTypeError(env, "Invalid diff request");
		if (db->tau_diff_attached || db->tau_session) return ThrowTypeError(env, "Diff requires an idle capture connection");
		auto before = request.Get("before").As<Napi::Buffer<char>>();
		if (!before.Length() || before.Length() > static_cast<size_t>(MAX_BUFFER_SIZE)) return ThrowRangeError(env, "Invalid diff snapshot size");
		auto tables = request.Get("tables").As<Napi::Array>();
		std::vector<std::string> names;
		for (uint32_t index=0; index<tables.Length(); ++index) {
			auto value=tables.Get(index);
			if (!value.IsString()) return ThrowTypeError(env,"Invalid diff table");
			auto name=value.As<Napi::String>().Utf8Value();
			if (name.empty() || name.find('\0')!=std::string::npos) return ThrowTypeError(env,"Invalid diff table name");
			names.push_back(name);
		}
		db->tau_diff_image.assign(before.Data(),before.Data()+before.Length());
		int status=sqlite3_exec(db->db_handle,"ATTACH ':memory:' AS replica_before",nullptr,nullptr,nullptr);
		if (status!=SQLITE_OK) return TauSync::Fail(env,db,status);
		db->tau_diff_attached=true;
		status=sqlite3_deserialize(db->db_handle,"replica_before",reinterpret_cast<unsigned char*>(db->tau_diff_image.data()),before.Length(),before.Length(),SQLITE_DESERIALIZE_READONLY);
		sqlite3_session* session=nullptr;
		if (status==SQLITE_OK) status=sqlite3session_create(db->db_handle,"main",&session);
		for (const auto& name:names) {
			if (status!=SQLITE_OK) break;
			status=sqlite3session_attach(session,name.c_str());
			if (status==SQLITE_OK) {
				char* message=nullptr;
				status=sqlite3session_diff(session,"replica_before",name.c_str(),&message);
				sqlite3_free(message);
			}
		}
		int length=0;
		void* bytes=nullptr;
		if (status==SQLITE_OK) status=sqlite3session_changeset(session,&length,&bytes);
		if (session) sqlite3session_delete(session);
		int detached=sqlite3_exec(db->db_handle,"DETACH replica_before",nullptr,nullptr,nullptr);
		if (detached==SQLITE_OK) {db->tau_diff_attached=false; db->tau_diff_image.clear();}
		if (status==SQLITE_OK) status=detached;
		if (status!=SQLITE_OK) {sqlite3_free(bytes); return TauSync::Fail(env,db,status);}
		auto result=Napi::Buffer<char>::Copy(env,length?static_cast<char*>(bytes):"",length);
		sqlite3_free(bytes);
		return result;
	}
	if (action == "inspect" || action == "apply" || action == "applyCaptured") {
		if (!info[1].IsBuffer()) return ThrowTypeError(env, "Expected a changeset Buffer");
		auto bytes = info[1].As<Napi::Buffer<char>>();
		if (bytes.Length() > static_cast<size_t>(MAX_BUFFER_SIZE)) return ThrowRangeError(env, "Changeset exceeds SQLite input limit");
		if (action == "inspect") {
			auto rows = Napi::Array::New(env);
			int status = TauSync::Inspect(env, bytes.Data(), static_cast<int>(bytes.Length()), rows);
			if (status != SQLITE_OK) return TauSync::Fail(env, db, status);
			return rows;
		}
		if (sqlite3_get_autocommit(db->db_handle)) return ThrowTypeError(env, "Apply requires an outer transaction");
		int triggers = 1;
		if (action == "applyCaptured") {
			int status = sqlite3_db_config(db->db_handle, SQLITE_DBCONFIG_ENABLE_TRIGGER, -1, &triggers);
			if (status != SQLITE_OK) return TauSync::Fail(env, db, status);
			status = sqlite3_db_config(db->db_handle, SQLITE_DBCONFIG_ENABLE_TRIGGER, 0, nullptr);
			if (status != SQLITE_OK) return TauSync::Fail(env, db, status);
		}
		std::vector<TauSync::Conflict> conflicts;
		db->busy = true;
		int status = sqlite3changeset_apply_v2(db->db_handle, static_cast<int>(bytes.Length()), bytes.Data(), nullptr, TauSync::AbortConflict, &conflicts, nullptr, nullptr, SQLITE_CHANGESETAPPLY_FKNOACTION);
		db->busy = false;
		if (action == "applyCaptured") {
			int restored = sqlite3_db_config(db->db_handle, SQLITE_DBCONFIG_ENABLE_TRIGGER, triggers, nullptr);
			if (restored != SQLITE_OK) return TauSync::Fail(env, db, restored);
		}
		if (db->was_js_error) { db->ThrowDatabaseError(env); return env.Undefined(); }
		auto result = Napi::Object::New(env);
		auto problems = Napi::Array::New(env, conflicts.size());
		for (uint32_t index = 0; index < conflicts.size(); ++index) {
			auto conflict = Napi::Object::New(env);
			conflict.Set("type", Napi::Number::New(env, conflicts[index].type));
			conflict.Set("table", conflicts[index].table);
			problems.Set(index, conflict);
		}
		result.Set("status", Napi::Number::New(env, status));
		result.Set("conflicts", problems);
		return result;
	}
	if (action == "readStart") {
		if (db->tau_read_scope) return ThrowTypeError(env, "A synchronous read scope is already active");
		db->tau_scope_reads.clear();
		db->tau_read_scope = true;
		return env.Undefined();
	}
	if (action == "readEnd") {
		if (!db->tau_read_scope) return ThrowTypeError(env, "No read scope is active");
		db->tau_read_scope = false;
		auto tables = Napi::Array::New(env, db->tau_scope_reads.size());
		uint32_t index = 0;
		for (const auto& name : db->tau_scope_reads) tables.Set(index++, name);
		return tables;
	}
	return ThrowTypeError(env, "Unknown internal driver command");
}
