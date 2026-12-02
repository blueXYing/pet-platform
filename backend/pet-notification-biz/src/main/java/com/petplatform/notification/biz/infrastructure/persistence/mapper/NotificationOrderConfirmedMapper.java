package com.petplatform.notification.biz.infrastructure.persistence.mapper;

import java.time.LocalDateTime;
import org.apache.ibatis.annotations.Param;

public interface NotificationOrderConfirmedMapper {
  void setTimeZoneUtc();

  int insert(
      @Param("id") long id,
      @Param("userId") long userId,
      @Param("orderId") long orderId,
      @Param("title") String title,
      @Param("content") String content,
      @Param("createdAt") LocalDateTime createdAt);
}
