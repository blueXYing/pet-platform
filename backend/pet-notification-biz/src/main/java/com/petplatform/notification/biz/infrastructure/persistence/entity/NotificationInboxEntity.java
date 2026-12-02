package com.petplatform.notification.biz.infrastructure.persistence.entity;

/** Read projection of the notification inbox row (schema 06 section 11). */
public class NotificationInboxEntity {
  private Long id;
  private String receiverType;
  private Long receiverId;
  private String category;
  private String messageType;
  private String bizType;
  private Long bizId;
  private String title;
  private String content;
  private Boolean mandatoryInbox;
  /**
   * {@code read_at} / {@code created_at} are DATETIME columns holding UTC wall-clock time (every
   * writer stores UTC). They are mapped as {@link java.time.LocalDateTime} on purpose: MyBatis
   * reads and writes that type literally, so the value no longer depends on the JDBC connection's
   * time zone. Mapped as OffsetDateTime they were interpreted in the connection zone — on an
   * Asia/Shanghai connection every notification read 8 hours early (2026-12-02). The service
   * converts to instants with {@link java.time.ZoneOffset#UTC}.
   */
  private java.time.LocalDateTime readAt;
  private java.time.LocalDateTime createdAt;

  public Long getId() { return id; }
  public void setId(Long id) { this.id = id; }
  public String getReceiverType() { return receiverType; }
  public void setReceiverType(String receiverType) { this.receiverType = receiverType; }
  public Long getReceiverId() { return receiverId; }
  public void setReceiverId(Long receiverId) { this.receiverId = receiverId; }
  public String getCategory() { return category; }
  public void setCategory(String category) { this.category = category; }
  public String getMessageType() { return messageType; }
  public void setMessageType(String messageType) { this.messageType = messageType; }
  public String getBizType() { return bizType; }
  public void setBizType(String bizType) { this.bizType = bizType; }
  public Long getBizId() { return bizId; }
  public void setBizId(Long bizId) { this.bizId = bizId; }
  public String getTitle() { return title; }
  public void setTitle(String title) { this.title = title; }
  public String getContent() { return content; }
  public void setContent(String content) { this.content = content; }
  public Boolean getMandatoryInbox() { return mandatoryInbox; }
  public void setMandatoryInbox(Boolean mandatoryInbox) { this.mandatoryInbox = mandatoryInbox; }
  public java.time.LocalDateTime getReadAt() { return readAt; }
  public void setReadAt(java.time.LocalDateTime readAt) { this.readAt = readAt; }
  public java.time.LocalDateTime getCreatedAt() { return createdAt; }
  public void setCreatedAt(java.time.LocalDateTime createdAt) { this.createdAt = createdAt; }
}
