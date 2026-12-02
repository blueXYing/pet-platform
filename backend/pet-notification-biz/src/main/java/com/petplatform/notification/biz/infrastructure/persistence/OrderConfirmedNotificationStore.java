package com.petplatform.notification.biz.infrastructure.persistence;

import com.petplatform.event.api.DispatchedEvent;
import com.petplatform.notification.biz.infrastructure.persistence.mapper.NotificationOrderConfirmedMapper;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Objects;
import java.util.function.BiPredicate;
import javax.sql.DataSource;
import org.mybatis.spring.SqlSessionFactoryBean;
import org.mybatis.spring.SqlSessionTemplate;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Notification-owned transaction for the customer "order confirmed" inbox write: the platform
 * consume guard and the inbox insert commit together (same discipline as the service-review and
 * merchant-review notification stores).
 */
public final class OrderConfirmedNotificationStore {
  private final SqlSessionTemplate sql;
  private final TransactionTemplate transaction;
  private final BiPredicate<String, DispatchedEvent> consumeGuard;

  public OrderConfirmedNotificationStore(
      DataSource source, BiPredicate<String, DispatchedEvent> consumeGuard) {
    Objects.requireNonNull(source);
    this.consumeGuard = Objects.requireNonNull(consumeGuard);
    this.transaction = new TransactionTemplate(new DataSourceTransactionManager(source));
    this.transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    try {
      var factory = new SqlSessionFactoryBean();
      factory.setDataSource(source);
      factory.setMapperLocations(
          new PathMatchingResourcePatternResolver()
              .getResources("classpath*:mapper/NotificationOrderConfirmedMapper.xml"));
      sql = new SqlSessionTemplate(Objects.requireNonNull(factory.getObject()));
    } catch (Exception failure) {
      throw new IllegalStateException("notification mapper initialization failed");
    }
  }

  public void recordOnce(
      String consumer,
      DispatchedEvent event,
      long id,
      long userId,
      long orderId,
      String title,
      String content,
      OffsetDateTime createdAt) {
    recordOnce(consumer, event, id, userId, orderId, title, content, createdAt, null);
  }

  /** NTF-002 hook: {@code afterInboxInsert} (nullable) runs inside the same transaction. */
  public void recordOnce(
      String consumer,
      DispatchedEvent event,
      long id,
      long userId,
      long orderId,
      String title,
      String content,
      OffsetDateTime createdAt,
      Runnable afterInboxInsert) {
    transaction.executeWithoutResult(
        status -> {
          var mapper = sql.getMapper(NotificationOrderConfirmedMapper.class);
          mapper.setTimeZoneUtc();
          if (!consumeGuard.test(consumer, event)) return;
          if (mapper.insert(
                  id,
                  userId,
                  orderId,
                  title,
                  content,
                  createdAt.withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime())
              != 1) {
            throw new IllegalStateException("notification was not persisted");
          }
          if (afterInboxInsert != null) afterInboxInsert.run();
        });
  }

  /**
   * Marks the event consumed for this consumer without writing an inbox row (events that
   * predate the receiver field — see the consumer); the claim commits on its own so a redelivery
   * stays a no-op.
   */
  public void claimOnly(String consumer, DispatchedEvent event) {
    transaction.executeWithoutResult(status -> consumeGuard.test(consumer, event));
  }
}
