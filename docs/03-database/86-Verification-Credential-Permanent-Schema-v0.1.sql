-- 86-核销码长期有效 Schema 增量 v0.1（45号裁决补充 / 47号 v0.3，2026-12-01）
-- 本文件是**既有库的增量脚本**：新装库以 47 号的 CREATE TABLE 为准（已含下列定义），不要重复执行本文件。
-- 变更：verification_credential.expires_at 允许为空（新签发的核销码没有有效期，长期有效），
--       约束 chk_vc_expiry 放宽为「为空，或恰好等于签发后 5 分钟（历史旧码）」。
-- 执行前提：47 号的六张表已存在。幂等性：本脚本不可重复执行（CHECK 约束名已存在时会报错）。
-- 存量数据：已有的核销码行保留原 5 分钟有效期，按时间过期后由 AUTO 换成长期有效的新码，不需要回填。

ALTER TABLE verification_credential
    MODIFY COLUMN expires_at DATETIME(3) NULL;

ALTER TABLE verification_credential
    DROP CHECK chk_vc_expiry;

ALTER TABLE verification_credential
    ADD CONSTRAINT chk_vc_expiry CHECK(expires_at IS NULL OR expires_at=TIMESTAMPADD(MINUTE,5,issued_at));

-- 验收：列可空，且当前库里的历史码行全部满足约束（旧码 = 签发后 5 分钟）。
-- SELECT IS_NULLABLE FROM information_schema.columns
--  WHERE table_schema = DATABASE() AND table_name = 'verification_credential' AND column_name = 'expires_at';   -- 期望 YES
-- SELECT COUNT(*) FROM verification_credential WHERE expires_at IS NOT NULL AND expires_at <> TIMESTAMPADD(MINUTE,5,issued_at);   -- 期望 0
