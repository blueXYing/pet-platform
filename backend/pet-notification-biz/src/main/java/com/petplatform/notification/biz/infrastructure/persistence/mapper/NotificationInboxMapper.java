package com.petplatform.notification.biz.infrastructure.persistence.mapper;

import com.petplatform.notification.biz.infrastructure.persistence.entity.NotificationInboxEntity;
import java.time.LocalDateTime;
import org.apache.ibatis.annotations.Param;

/** Inbox read statements; SQL lives in NotificationInboxMapper.xml (CCR-W2-NOTIFICATION-001). */
public interface NotificationInboxMapper {

  NotificationInboxEntity selectInboxItem(
      @Param("id") long id, @Param("receiverId") long receiverId);

  long countInbox(@Param("receiverId") long receiverId);

  java.util.List<NotificationInboxEntity> selectInboxPage(
      @Param("receiverId") long receiverId,
      @Param("limit") int limit,
      @Param("offset") int offset);

  /**
   * {@code readAt} is UTC wall-clock, bound as {@link LocalDateTime} so the stored DATETIME is the
   * same on every connection time zone (see {@link NotificationInboxEntity}).
   */
  int markReadIfUnread(
      @Param("id") long id, @Param("receiverId") long receiverId, @Param("readAt") LocalDateTime readAt);

  /** NTF-002 delivery source lookup: binds the authoritative row by id and USER receiver. */
  NotificationInboxEntity selectDeliverySource(
      @Param("id") long id, @Param("receiverId") long receiverId);
}
