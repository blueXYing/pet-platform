package com.petplatform.boot.booking;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import com.petplatform.boot.config.PaymentCenterConfiguration;
import com.petplatform.boot.config.PaymentDispatchConfiguration;
import com.petplatform.boot.config.PaymentFoundationConfiguration;
import com.petplatform.event.api.IntegrationEventPublisher;
import com.petplatform.event.core.JdbcOutboxConsumeGuard;
import com.petplatform.order.api.query.OrderPaymentFactsApi;
import com.petplatform.payment.api.command.PaymentCenterApi;
import com.petplatform.payment.api.command.PaymentConfirmationApi;
import com.petplatform.payment.api.command.PaymentPreparationApi;
import com.petplatform.payment.biz.application.PaymentChannel;
import com.petplatform.payment.biz.application.PaymentDispatchService;
import com.petplatform.payment.biz.application.PaymentMerchantBindings;
import com.petplatform.payment.biz.application.PaymentNotificationService;
import com.petplatform.payment.biz.application.PaymentReceiptVerifier;
import com.petplatform.schedule.api.protection.ScheduleCapacityGuardApi;
import com.petplatform.user.api.query.PaymentIdentityApi;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.Map;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

class PaymentDispatchConfigurationTest {
    @TempDir Path temporary;

    private ApplicationContextRunner runner() {
        return new ApplicationContextRunner().withUserConfiguration(PaymentDispatchConfiguration.class);
    }

    /** Every dependency both payment configurations need, with the given scripted channel and no live I/O. */
    private ApplicationContextRunner configured(PaymentChannel channel) throws Exception {
        byte[] key = new byte[32];
        Path keyFile = temporary.resolve("both-switches-key");
        Files.writeString(keyFile, Base64.getEncoder().encodeToString(key));
        return dependencies().withBean(PaymentChannel.class, () -> channel)
                .withBean(PaymentIdentityApi.class, () -> mock(PaymentIdentityApi.class))
                .withPropertyValues("pet.payment.enabled=true",
                        "pet.payment.dispatch.environment=SIT",
                        "pet.payment.dispatch.parameter-key-path=" + keyFile,
                        "pet.payment.dispatch.out-org-code=TEST_ORG",
                        "pet.payment.dispatch.subject=pet service",
                        "pet.payment.dispatch.request-ip=127.0.0.1",
                        "pet.payment.dispatch.notify-url=https://example.test/notify");
    }

    /**
     * CCR-PAY-CONFIRM-001: the ORDER dispatch settings became a bean next to the payment center's
     * own Settings bean. With both switches on there are two beans of that type, and each consumer
     * must still resolve its own by name — otherwise the application would not start.
     */
    @Test void bothPaymentSwitchesOnStartWithEachConsumerBoundToItsOwnSettings() throws Exception {
        configured(mock(PaymentChannel.class)).withUserConfiguration(PaymentCenterConfiguration.class)
                .withBean(PaymentMerchantBindings.class, () -> new PaymentMerchantBindings() {
                    @Override public Binding require(String merchantId, String storeId) {
                        throw new AssertionError("not used at startup");
                    }
                    @Override public Binding requirePlatform() { return new Binding("PLATFORM", "TERM", "wxApp"); }
                })
                .withBean(IntegrationEventPublisher.class, () -> event -> {})
                .withBean(PaymentReceiptVerifier.class, () -> (headers, body, expected) -> null)
                .withBean(JdbcOutboxConsumeGuard.class, () -> mock(JdbcOutboxConsumeGuard.class))
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(context).hasSingleBean(PaymentDispatchService.class);
                    assertThat(context).hasSingleBean(PaymentConfirmationApi.class);
                    assertThat(context).hasSingleBean(PaymentCenterApi.class);
                    assertThat(context.getSourceApplicationContext(
                            org.springframework.context.ConfigurableApplicationContext.class)
                            .getBeansOfType(PaymentDispatchService.Settings.class)).hasSize(2);
                });
    }

    @Test void confirmationKernelRidesThePaymentSwitchAndStaysDormantAtStartup() throws Exception {
        PaymentChannel channel = mock(PaymentChannel.class);
        configured(channel).run(context -> {
            assertThat(context).hasNotFailed().hasSingleBean(PaymentConfirmationApi.class);
            org.mockito.Mockito.verifyNoInteractions(channel);
        });
        runner().run(context -> assertThat(context).doesNotHaveBean(PaymentConfirmationApi.class));
    }

    private ApplicationContextRunner dependencies() {
        return runner().withBean(DataSource.class, () -> mock(DataSource.class))
                .withBean(com.petplatform.common.SnowflakeIdGenerator.class, () -> () -> 1L)
                .withBean(ScheduleCapacityGuardApi.class, () -> mock(ScheduleCapacityGuardApi.class))
                .withBean(OrderPaymentFactsApi.class, () -> mock(OrderPaymentFactsApi.class))
                .withBean(PaymentPreparationApi.class, () -> mock(PaymentPreparationApi.class))
                .withBean(PaymentNotificationService.class, () -> mock(PaymentNotificationService.class))
                .withBean(PaymentFoundationConfiguration.LakalaSettings.class,
                        () -> new PaymentFoundationConfiguration.LakalaSettings(Map.of(), null, "Asia/Shanghai"));
    }

    @Test void defaultOffNeverRegistersChannelOrDispatch() {
        runner().run(context -> {
            assertThat(context).doesNotHaveBean(PaymentDispatchService.class);
            assertThat(context).doesNotHaveBean(PaymentChannel.class);
        });
    }

    @Test void enabledWithoutCredentialsFailsBeforeAnyChannelCall() {
        dependencies().withPropertyValues("pet.payment.enabled=true")
                .run(context -> assertThat(context).hasFailed());
    }

    @Test void explicitlyConfiguredInternalServiceRemainsDormantAtStartup() throws Exception {
        byte[] key = new byte[32];
        new java.security.SecureRandom().nextBytes(key);
        Path keyFile = temporary.resolve("temporary-test-key");
        Files.writeString(keyFile, Base64.getEncoder().encodeToString(key));
        PaymentChannel channel = mock(PaymentChannel.class);
        dependencies().withBean(PaymentChannel.class, () -> channel)
                .withPropertyValues("pet.payment.enabled=true",
                        "pet.payment.dispatch.parameter-key-path=" + keyFile,
                        "pet.payment.dispatch.out-org-code=TEST_ORG",
                        "pet.payment.dispatch.subject=pet service",
                        "pet.payment.dispatch.request-ip=127.0.0.1",
                        "pet.payment.dispatch.notify-url=https://example.test/notify")
                .run(context -> {
                    assertThat(context).hasNotFailed().hasSingleBean(PaymentDispatchService.class);
                    org.mockito.Mockito.verifyNoInteractions(channel);
                });
    }
}
