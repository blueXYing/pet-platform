"""Negative document checks for the approved private-material boundary; no live HTTP claim."""
import copy
import unittest
import yaml
from contract_smoke import SPEC, check, PRIVATE_ASSET_OPERATIONS


class PrivateAssetContractRegressions(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.baseline = yaml.safe_load(SPEC.read_text(encoding='utf-8'))

    def setUp(self):
        self.spec = copy.deepcopy(self.baseline)

    def operation(self, name):
        method, path = PRIVATE_ASSET_OPERATIONS[name]
        return self.spec['paths'][path][method]

    def reject(self, mutate):
        mutate()
        with self.assertRaises((AssertionError, KeyError, StopIteration)):
            check(self.spec)

    def test_current_surface_independent_counts(self):
        result = check(self.spec)
        # 135 = 134 (develop through the merchant-order-actions / refund-apply merge) + 1
        # contract-10 §4.1 supplement merchant order list GET (merchantListOrders; OWNER
        # store-scoped read-only family).
        # 134 = 133 (develop through the notification-preference slice) + 1 contract-54 §7
        # staff invitation list operation (cListMyStaffInvitations; employee-side
        # self-service list, read-only family).
        # 133 = develop 126 + net 1 from the aftersale-pages surface merge (24 Contract51 AFS
        # operations consolidated, 2 legacy drafts retired, overlap with develop resolved)
        # + 4 CCR-C006 coupon/points C-side read-only operations
        # + 2 notification preference operations (SSOT §16.4 slice: GET/PUT pair).
        # The verification HTTP slice adds no new operationId: it flips the two pinned
        # credential routes to implemented default-off and re-pins the legacy merchant
        # verify route inside VERIFICATION_HTTP_OPERATIONS (3 overlapping operations).
        # 141 = 135 + 6 review-appeal operations (contract-56 §Review Appeal: merchant 3
        # — merchantListReviews/merchantGetReview/merchantAppealReview — plus admin 3
        # — adminListReviewAppeals/adminGetReviewAppeal/adminDecideReviewAppeal).
        # 135 = develop through the reschedule/review-creation slices (3432 + 134 + 133 lineage above).
        # 143 = 141 + 2 net-new contract-57 merchant refund application operations
        # (merchantListRefundApplications / merchantReadRefundApplication). The approve
        # /reject drafts (merchantApproveRefund / merchantRejectRefund) pre-existed in
        # develop's baseline and are only re-pinned implemented default-off into
        # MERCHANT_REFUND_HTTP_OPERATIONS (family census = 4).
        # 150 = 143 + 7 contract-58 points earn operations (32号 ruling second batch:
        # C face cGetSignInStatus/cSignIn/cListPointsTasks/cClaimPointsReward/
        # cBindReferralCode plus admin face adminGetPointsTaskConfig/
        # adminUpdatePointsTaskConfig; the earn surface only accrues, never spends).
        # 163 = 150 + 13 parallel-batch operations (favorites/footprints 7 + addresses 6).
        # 166 = 163 + 3 contract-62 encyclopedia read operations (2026-10-14: anonymous-browse
        # GET trio cListEncyclopediaCategories/cListEncyclopediaBreeds/cGetEncyclopediaBreed;
        # the face is read-only and accrues no writes).
        # 170 = 163 + 7 contract-63 admin trade read operations (63号 ADM-002/A-003:
        # seven GET-only routes — adminListTradeOrders/adminGetTradeOrder/
        # adminListTradeOrderStatusLogs/adminListTradeRefunds/adminGetTradeRefund/
        # adminListTradeVerifications/adminGetTradeVerification; no write route).
        # 176 = 173 + 3 new contract-63 v0.2 disposal paths (33号裁决 2026-10-15: refund
        # channel-query/retry + merchant disable; abnormal-close already existed as the legacy
        # draft that graduated into the disposal face; union slices stay:
        # 163 baseline + 3 encyclopedia + 7 admin trade reads).
        # 204 = 176 + 8 governance + 20 contract-65 admin ops console operations (A-005)
        # gap slice: five merchant-ledger/staff routes + three schedule view routes; GET-only).
        # 205 = 204 + 1 contract-65 v0.2 §4.3 grant route (user ruling 2026-10-16,
        # CCR-CPN-GRANT-001 minimum; kernel switch pet.coupon.grant.enabled stays default off).
        # 206 = 205 + 1 contract-65 v0.3 §4.4 void route (user ruling 2026-10-16 doc 36
        # minimal authorization, CCR-CPN-VOID-001; kernel switch pet.coupon.void.enabled
        # stays default off).
        self.assertEqual(result['operations'], 245)  # 244 + 1 CCR-PAY-CONFIRM-001 C order payment-confirmation route (POST, 2026-12-02); 244 = 242 + 2 CCR-SCH-SLOT-003 schedule week-template routes (GET+PUT, 2026-11-13); 242 = 239 + 3 CCR-SCH-SLOT-002 schedule routes (batch-generate/booking-window GET+PUT, 2026-11-13); 239 = 238 + 1 merchant verification-record read (CCR-M-VERIFY-RECORD-001, 2026-11-12); 238 = 236 + 2 merchant readside CCR reads (2026-11-06); 236 = 206 + 6 wiring batch (68号 records x4 + services/cities)
        self.assertEqual(result['privateAssetOperations'], 3)
        # abnormalCloseOrder graduated to the contract-63 v0.2 disposal face (2026-10-15).
        self.assertEqual(result['legacyOperations'], 13)
        self.assertEqual(result['aftersaleOperations'], 24)
        self.assertEqual(result['authOperations'], 36)
        self.assertEqual(result['merchantOperations'], 8)
        self.assertEqual(result['applicationOperations'], 11)
        self.assertEqual(result['serviceCatalogOperations'], 2)
        self.assertEqual(result['storeCatalogOperations'], 2)
        self.assertEqual(result['scheduleAvailabilityOperations'], 1)
        self.assertEqual(result['scheduleWriteOperations'], 18)  # 16 + 2 CCR-SCH-SLOT-003 (week-template GET+PUT, 2026-11-13); 16 = 13 + 3 CCR-SCH-SLOT-002 (batch-generate/booking-window GET+PUT, 2026-11-13)
        self.assertEqual(result['couponPointsReadOperations'], 4)
        self.assertEqual(result['verificationHttpOperations'], 3)
        self.assertEqual(result['serviceWriteOperations'], 11)
        self.assertEqual(result['staffInvitationListOperations'], 1)
        self.assertEqual(result['merchantOrderHttpOperations'], 2)
        self.assertEqual(result['merchantOrderListOperations'], 1)
        self.assertEqual(result['refundHttpOperations'], 1)
        self.assertEqual(result['reviewAppealHttpOperations'], 7)  # 6 + reviews/summary (CCR-M-REVIEW-VIEW-001)
        self.assertEqual(result['merchantRefundHttpOperations'], 4)
        self.assertEqual(result['pointsTaskOperations'], 7)
        self.assertEqual(result['favtrackHttpOperations'], 7)

    def test_all_private_operations_require_current_bearer_audience_and_default_off(self):
        for name in PRIVATE_ASSET_OPERATIONS:
            for field, value in [('security', []), ('x-audience', 'PUBLIC'), ('x-default-enabled', True)]:
                with self.subTest(name=name, field=field):
                    self.spec = copy.deepcopy(self.baseline)
                    self.reject(lambda: self.operation(name).__setitem__(field, value))

    def test_upload_location_owner_and_non_ready_fields_rejected(self):
        for field in ['url', 'objectKey', 'ownerUserId']:
            with self.subTest(field=field):
                self.spec = copy.deepcopy(self.baseline)
                self.reject(lambda: self.spec['components']['schemas']['PrivateAssetUploadResult']['properties'].__setitem__(field, {'type': 'string'}))
        self.spec = copy.deepcopy(self.baseline)
        self.reject(lambda: self.spec['components']['schemas']['PrivateAssetUploadResult']['properties']['status']['enum'].append('SCANNING'))

    def test_upload_closed_payload_binary_and_purpose_required(self):
        for field, value in [('additionalProperties', True), ('required', ['file'])]:
            self.spec = copy.deepcopy(self.baseline)
            body = self.operation('uploadPrivateAsset')['requestBody']['content']['multipart/form-data']['schema']
            self.reject(lambda: body.__setitem__(field, value))
        self.spec = copy.deepcopy(self.baseline)
        body = self.operation('uploadPrivateAsset')['requestBody']['content']['multipart/form-data']['schema']
        self.reject(lambda: body['properties']['file'].__setitem__('format', 'byte'))

    def test_upload_hash_bytes_and_mime_limits_cannot_weaken(self):
        for field, change in [('bytes', {'type': 'integer', 'format': 'int64', 'minimum': 0, 'maximum': 99999999}), ('objectSha256', {'type': 'string'}), ('mediaType', {'type': 'string', 'enum': ['image/png', 'image/jpeg', 'image/svg+xml']})]:
            self.spec = copy.deepcopy(self.baseline)
            self.reject(lambda: self.spec['components']['schemas']['PrivateAssetUploadResult']['properties'].__setitem__(field, change))

    def test_creation_replay_and_request_key_required(self):
        self.reject(lambda: self.operation('uploadPrivateAsset')['responses'].pop('200'))
        self.spec = copy.deepcopy(self.baseline)
        self.reject(lambda: self.operation('uploadPrivateAsset')['parameters'].clear())

    def test_terminal_upload_rejection_must_be_distinct_from_generic_validation(self):
        self.reject(lambda: self.operation('uploadPrivateAsset')['responses'].pop('422'))
        self.spec = copy.deepcopy(self.baseline)
        self.reject(lambda: self.spec['components']['schemas']['PrivateAssetErrorEnvelope']['properties']['code']['enum'].remove('PRIVATE_ASSET_REJECTED'))

    def test_sensitive_errors_cannot_return_material_or_grant(self):
        self.reject(lambda: self.spec['components']['schemas']['PrivateAssetErrorEnvelope']['properties'].__setitem__('data', {'$ref': '#/components/schemas/PrivateAssetUploadResult'}))

    def test_grant_requires_purpose_reason_confirmation_and_revision(self):
        for field in ['reason', 'purposeCode', 'confirmed', 'submissionRevisionId']:
            self.spec = copy.deepcopy(self.baseline)
            self.reject(lambda: self.spec['components']['schemas']['PrivateAssetGrantRequest']['required'].remove(field))

    def test_grant_never_returns_absolute_storage_url(self):
        self.reject(lambda: self.spec['components']['schemas']['PrivateAssetGrantResult']['properties'].__setitem__('readUrl', {'type': 'string', 'format': 'uri'}))

    def test_grant_once_ttl_and_current_authorization_are_hard_gates(self):
        for name in ['issuePrivateAssetReadGrant', 'consumePrivateAssetReadGrant']:
            for key, value in [('x-single-use', False), ('x-grant-ttl-seconds', 3600), ('x-recheck-current-authorization', False)]:
                self.spec = copy.deepcopy(self.baseline)
                self.reject(lambda: self.operation(name).__setitem__(key, value))

    def test_claimant_and_revision_authorization_cannot_disappear(self):
        self.reject(lambda: self.operation('issuePrivateAssetReadGrant').pop('x-authorization'))

    def test_proxy_no_cache_nosniff_jpeg_png_and_consumed_failure_required(self):
        for header in ['Cache-Control', 'Pragma', 'X-Content-Type-Options']:
            self.spec = copy.deepcopy(self.baseline)
            self.reject(lambda: self.operation('consumePrivateAssetReadGrant')['responses']['200']['headers'].pop(header))
        for content in [
            {'image/png': {'schema': {'type': 'string', 'format': 'binary'}}},
            {'image/jpeg': {'schema': {'type': 'string', 'format': 'binary'}}},
            {
                'image/png': {'schema': {'type': 'string', 'format': 'binary'}},
                'image/jpeg': {'schema': {'type': 'string', 'format': 'binary'}},
                'image/gif': {'schema': {'type': 'string', 'format': 'binary'}},
            },
        ]:
            with self.subTest(content=content):
                self.spec = copy.deepcopy(self.baseline)
                self.reject(lambda: self.operation('consumePrivateAssetReadGrant')['responses']['200'].__setitem__('content', content))
        self.spec = copy.deepcopy(self.baseline)
        self.reject(lambda: self.operation('consumePrivateAssetReadGrant')['responses'].pop('410'))

    def test_private_route_removed_or_unknown_operation_not_whitelisted(self):
        self.reject(lambda: self.spec['paths'].pop('/c/private-assets'))
        self.spec = copy.deepcopy(self.baseline)
        self.reject(lambda: self.operation('uploadPrivateAsset').__setitem__('operationId', 'newUnreviewedUpload'))


if __name__ == '__main__':
    unittest.main()
