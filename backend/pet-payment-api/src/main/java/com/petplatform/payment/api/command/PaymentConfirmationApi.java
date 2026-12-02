package com.petplatform.payment.api.command;

import com.petplatform.payment.api.dto.PaymentConfirmationTypes.ConfirmChannelResultCommand;
import com.petplatform.payment.api.dto.PaymentConfirmationTypes.ConfirmedResult;

/** Internal synchronous "query the channel now" kernel for the buyer's payment confirmation. */
public interface PaymentConfirmationApi {
    ConfirmedResult confirm(ConfirmChannelResultCommand command);
}
