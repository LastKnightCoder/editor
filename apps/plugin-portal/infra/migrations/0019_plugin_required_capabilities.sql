-- 插件级宿主能力前置要求：与版本清单 requires 取并集，覆盖存量版本并作为审核兜底。
ALTER TABLE plugins ADD COLUMN required_capabilities TEXT NOT NULL DEFAULT '[]';
