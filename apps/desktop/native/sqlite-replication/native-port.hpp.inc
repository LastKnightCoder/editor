public:

	void TauInitialize();
	static int TauCommit(void*);
	static void TauRollback(void*);
	void TauBeginPrepare() { tau_preparing_reads.clear(); }
	void TauRememberStatement(sqlite3_stmt* statement) { tau_statement_reads[statement] = tau_preparing_reads; }
	void TauForgetStatement(sqlite3_stmt* statement) { tau_statement_reads.erase(statement); }
	void TauRecordRead(sqlite3_stmt* statement) {
		if (!tau_read_scope) return;
		auto found = tau_statement_reads.find(statement);
		if (found != tau_statement_reads.end()) tau_scope_reads.insert(found->second.begin(), found->second.end());
	}
	void TauClose() {
		if (tau_commit_wake) {
			sqlite3_commit_hook(db_handle, nullptr, nullptr);
			sqlite3_rollback_hook(db_handle, nullptr, nullptr);
			tau_commit_wake->data = nullptr;
			uv_close(reinterpret_cast<uv_handle_t*>(tau_commit_wake), [](uv_handle_t* handle) { delete reinterpret_cast<uv_async_t*>(handle); });
			tau_commit_wake = nullptr;
			tau_commit_listener.Reset();
		}
		if (tau_session) sqlite3session_delete(tau_session);
		if (tau_delta) sqlite3session_delete(tau_delta);
		tau_session = nullptr;
		tau_delta = nullptr;
	}

private:

	static NODE_METHOD(JS_tauSync);
	static int TauAuthorize(void*, int, const char*, const char*, const char*, const char*);
	sqlite3_session* tau_session = nullptr;
	sqlite3_session* tau_delta = nullptr;
	uv_async_t* tau_commit_wake = nullptr;
	Napi::FunctionReference tau_commit_listener;
	bool tau_read_scope = false;
	std::set<std::string> tau_preparing_reads;
	std::set<std::string> tau_scope_reads;
	std::unordered_map<sqlite3_stmt*, std::set<std::string>> tau_statement_reads;
	std::vector<char> tau_diff_image;
	bool tau_diff_attached = false;
