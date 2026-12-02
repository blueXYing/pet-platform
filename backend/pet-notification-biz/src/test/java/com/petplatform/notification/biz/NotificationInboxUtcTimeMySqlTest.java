package com.petplatform.notification.biz;

import static org.junit.jupiter.api.Assertions.*;

import com.petplatform.common.CommandContext;
import com.petplatform.common.OperatorType;
import com.petplatform.common.QueryContext;
import com.petplatform.notification.api.command.NotificationReadCommandApi.MarkReadCommand;
import com.petplatform.notification.api.dto.NotificationTypes.NotificationItem;
import com.petplatform.notification.api.dto.NotificationTypes.ReadReceipt;
import com.petplatform.notification.biz.application.NotificationInboxService;
import com.petplatform.notification.biz.infrastructure.persistence.NotificationInboxStore;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

/**
 * The inbox keeps UTC wall-clock DATETIME. Every other fixture in this module reads it through a
 * UTC pool, which hid a production defect: on the deployed Asia/Shanghai connection every
 * notification read eight hours early, and mark-read stored Beijing wall-clock instead of UTC.
 * This test drives the service through a production-shaped (+08:00) pool and proves the instants
 * are exact and the stored read time is UTC — whichever pool reads the row afterwards.
 */
class NotificationInboxUtcTimeMySqlTest {
  private static final long NOTIFICATION_ID = 770_001L;
  private static final String NOTIFICATION = Long.toString(NOTIFICATION_ID);
  private static final long RECEIVER = 1001L;

  @Test
  void inboxTimesStayExactOnAnAsiaShanghaiConnection() throws Exception {
    try (var db = new MySqlNotificationTestDatabase()) {
      // A notification store wrote the row with UTC wall-clock, as they all do.
      db.jdbc()
          .update(
              "INSERT INTO notification (id,receiver_type,receiver_id,category,message_type,"
                  + "title,content,mandatory_inbox,created_at) VALUES (?,'USER',?,'SYSTEM',"
                  + "'ORDER_CONFIRMED','订单已确认','商家已确认您的订单，将按预约时间为您服务。',1,?)",
              NOTIFICATION_ID,
              RECEIVER,
              LocalDateTime.parse("2026-12-02T08:01:06.077"));
      var service =
          new NotificationInboxService(
              new NotificationInboxStore(db.shanghaiDataSource()),
              Clock.fixed(Instant.parse("2026-12-02T08:11:33.999123456Z"), ZoneOffset.UTC));
      var owner = new QueryContext("trace", OperatorType.USER, Long.toString(RECEIVER));

      // The created time is the stored UTC instant — not eight hours earlier.
      NotificationItem item = service.listInbox(1, 20, owner).items().getFirst();
      assertEquals(OffsetDateTime.parse("2026-12-02T08:01:06.077Z"), item.createdAt());
      assertNull(item.readAt());
      assertEquals(item.createdAt(), service.getInboxItem(NOTIFICATION, owner).createdAt());

      // Marking read stores the UTC wall-clock instant, truncated to the column's milliseconds.
      ReadReceipt receipt =
          service.markRead(
              new MarkReadCommand(
                  NOTIFICATION,
                  new CommandContext(
                      "770001-read", "trace", OperatorType.USER, Long.toString(RECEIVER), "C_MINIAPP")));
      assertEquals(OffsetDateTime.parse("2026-12-02T08:11:33.999Z"), receipt.readAt());
      assertEquals(
          "2026-12-02 08:11:33.999",
          db.jdbc()
              .queryForObject(
                  "SELECT CAST(read_at AS CHAR) FROM notification WHERE id=?",
                  String.class,
                  NOTIFICATION_ID),
          "read_at must be stored as UTC wall-clock, not Beijing wall-clock");
      assertEquals(
          receipt.readAt(),
          service.markRead(
                  new MarkReadCommand(
                      NOTIFICATION,
                      new CommandContext(
                          "770001-replay",
                          "trace",
                          OperatorType.USER,
                          Long.toString(RECEIVER),
                          "C_MINIAPP")))
              .readAt(),
          "replays observe the stored instant unchanged");

      // A UTC pool (the shape every other fixture uses) reads the very same instants.
      var utcPool =
          new NotificationInboxService(
              new NotificationInboxStore(db.dataSource()), Clock.systemUTC());
      NotificationItem reread = utcPool.getInboxItem(NOTIFICATION, owner);
      assertEquals(item.createdAt(), reread.createdAt());
      assertEquals(receipt.readAt(), reread.readAt());
    }
  }
}
