-- 通知已读时间订正（2026-12-02，随「消息页按 Figma 116:5219 重做」一并交付）
--
-- 背景：收件箱 notification.created_at 一直按 UTC 墙钟写入；read_at 却经 JDBC 连接时区
-- （生产/开发连接为 serverTimezone=Asia/Shanghai）写成北京时间墙钟，读回时又被按连接时区解释，
-- 结果通知时间整体早 8 小时。代码修复后 read_at 与 created_at 都按 UTC 墙钟读写
-- （NotificationInboxEntity → LocalDateTime），不再依赖连接时区。
--
-- 适用范围：只用于「修复部署之前已经有通知被读过」的开发/测试库。生产库在修复部署前没有通知数据，无需执行。
--
-- ⚠ 不要整表盲目执行：修复部署之后新写入的 read_at 已经是 UTC，再减 8 小时就会错。
--   先用下面的查询逐行核对，只对「修复部署之前写入」的行按 id 订正。

-- 1) 核对：列出所有已读行。修复前写入的行，read_at（北京时间墙钟）比 created_at（UTC）晚 ≥ 8 小时。
SELECT id,
       CAST(created_at AS CHAR) AS created_at_utc,
       CAST(read_at AS CHAR)    AS read_at_stored,
       TIMESTAMPDIFF(MINUTE, created_at, read_at) AS minutes_after_create
FROM notification
WHERE read_at IS NOT NULL
ORDER BY created_at;

-- 2) 订正（把 id 换成第 1 步核对出的、修复部署之前写入的行）：
-- UPDATE notification SET read_at = DATE_SUB(read_at, INTERVAL 8 HOUR) WHERE id IN (/* ... */);

-- 3) 验收：订正后的 read_at 不早于 created_at，且不晚于当前 UTC 时间。
SELECT id, CAST(created_at AS CHAR) AS created_at_utc, CAST(read_at AS CHAR) AS read_at_utc
FROM notification
WHERE read_at IS NOT NULL
  AND (read_at < created_at OR read_at > UTC_TIMESTAMP(3));
-- 期望：空结果集。
