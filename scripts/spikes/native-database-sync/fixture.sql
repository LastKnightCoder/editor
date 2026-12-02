PRAGMA foreign_keys = ON;
CREATE TABLE parent(id INTEGER PRIMARY KEY NOT NULL, title TEXT NOT NULL UNIQUE, score REAL NOT NULL DEFAULT 0);
CREATE TABLE child(id INTEGER PRIMARY KEY NOT NULL, parent_id INTEGER NOT NULL REFERENCES parent(id) ON DELETE CASCADE, title TEXT);
CREATE TABLE fact_event(id INTEGER PRIMARY KEY NOT NULL, parent_id INTEGER NOT NULL REFERENCES parent(id) ON DELETE CASCADE, title TEXT);
CREATE TABLE totals(id INTEGER PRIMARY KEY NOT NULL CHECK(id=1), count INTEGER NOT NULL);
INSERT INTO totals VALUES(1,0);
CREATE TRIGGER parent_guard BEFORE INSERT ON parent WHEN NEW.title='forbidden'
BEGIN SELECT RAISE(ABORT,'parent title is forbidden'); END;
CREATE TRIGGER parent_fact AFTER INSERT ON parent WHEN tau_replica_mode()=0
BEGIN INSERT INTO fact_event VALUES(NEW.id*100+1,NEW.id,'created'); END;
CREATE TRIGGER parent_total_add AFTER INSERT ON parent
BEGIN UPDATE totals SET count=count+1 WHERE id=1; END;
CREATE TRIGGER parent_total_remove AFTER DELETE ON parent
BEGIN UPDATE totals SET count=count-1 WHERE id=1; END;
CREATE TABLE composite(left_key TEXT NOT NULL,right_key INTEGER NOT NULL,value BLOB,PRIMARY KEY(left_key,right_key));
CREATE TABLE typed(id INTEGER PRIMARY KEY NOT NULL,integer_value INTEGER,real_value REAL,text_value TEXT,blob_value BLOB,null_value TEXT);
CREATE TABLE swapping(id INTEGER PRIMARY KEY NOT NULL,token TEXT NOT NULL UNIQUE);
CREATE TABLE cycle(id INTEGER PRIMARY KEY NOT NULL,peer INTEGER REFERENCES cycle(id) DEFERRABLE INITIALLY DEFERRED);
CREATE VIEW parent_children AS SELECT parent.id,parent.title,child.title AS child_title FROM parent JOIN child ON child.parent_id=parent.id;
