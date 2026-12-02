-- 管理员回复记录写下回复者的 GitHub login（统一管理后台经服务绑定传入）；旧回复保持 NULL。
ALTER TABLE app_feedback_replies ADD COLUMN staff_login TEXT;
