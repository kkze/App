import {act, cleanup, fireEvent, render, screen} from '@testing-library/react-native';

import ComposeProviders from '@components/ComposeProviders';
import {CurrencyListContextProvider} from '@components/CurrencyListContextProvider';
import {LocaleContextProvider} from '@components/LocaleContextProvider';
import OnyxListItemProvider from '@components/OnyxListItemProvider';
import TransactionPreview from '@components/ReportActionItem/TransactionPreview';

import downloadAttachmentFile from '@libs/fileDownload/downloadAttachmentFile';
import ReceiptStorage from '@libs/ReceiptStorage';
import {getOriginalMessage, isSplitBillAction} from '@libs/ReportActionsUtils';
import {buildOptimisticIOUReportAction} from '@libs/ReportUtils';

import {getReceiptError} from '@userActions/IOU/MoneyRequestBuilder';
import {startSplitBill} from '@userActions/IOU/Split';

import CONST from '@src/CONST';
import ONYXKEYS from '@src/ONYXKEYS';
import type {Report, ReportAction, Transaction} from '@src/types/onyx';

import React from 'react';
import Onyx from 'react-native-onyx';

import getOnyxValue from '../utils/getOnyxValue';
import * as TestHelper from '../utils/TestHelper';
import {getCurrencyDecimalsLocal} from '../utils/TestHelper';
import waitForBatchedUpdatesWithAct from '../utils/waitForBatchedUpdatesWithAct';
import waitForNetworkPromises from '../utils/waitForNetworkPromises';

TestHelper.setupGlobalFetchMock();

jest.mock('@libs/fileDownload/downloadAttachmentFile', () => jest.fn());
// Only the web implementation can distinguish a live blob URL from one restored after a reload.
jest.mock('@libs/ReceiptStorage', () => jest.requireActual<{default: typeof ReceiptStorage}>('@libs/ReceiptStorage/index.ts'));

jest.mock('@react-navigation/native', () => ({
    ...jest.requireActual<Record<string, unknown>>('@react-navigation/native'),
    useRoute: () => ({name: 'Report', key: 'Report', params: {}}),
}));

jest.mock('@hooks/useScreenBoundDynamicRoute', () => () => (suffix: string) => suffix);

jest.mock('@hooks/useScreenWrapperTransitionStatus', () => ({
    __esModule: true,
    default: () => ({didScreenTransitionEnd: true}),
}));

const IOU_REPORT_ID = 'tp_label_iou';
const TRANSACTION_ID = 'tp_label_transaction';

const iouReport = {
    reportID: IOU_REPORT_ID,
    type: CONST.REPORT.TYPE.IOU,
    currency: CONST.CURRENCY.USD,
    stateNum: CONST.REPORT.STATE_NUM.SUBMITTED,
    statusNum: CONST.REPORT.STATUS_NUM.SUBMITTED,
} as Report;

const baseTransaction = {
    transactionID: TRANSACTION_ID,
    reportID: IOU_REPORT_ID,
    amount: 5000,
    currency: CONST.CURRENCY.USD,
    created: '2026-11-20',
    merchant: 'Coffee Shop',
    comment: {},
} as Transaction;

const actionParams = {
    getCurrencyDecimals: getCurrencyDecimalsLocal,
    currency: CONST.CURRENCY.USD,
    comment: '',
    participants: [],
    transactionID: TRANSACTION_ID,
    paymentType: undefined,
    iouReportID: IOU_REPORT_ID,
};
const iouAction = buildOptimisticIOUReportAction({...actionParams, type: CONST.IOU.REPORT_ACTION_TYPE.CREATE, amount: baseTransaction.amount});

function createFailedSplit(source: string) {
    const receipt = {source, filename: 'receipt.jpg', state: CONST.IOU.RECEIPT_STATE.SCAN_READY};
    const transaction: Transaction = {
        ...baseTransaction,
        reportID: CONST.REPORT.SPLIT_REPORT_ID,
        comment: {splits: [{accountID: 1}, {accountID: 2}]},
        amount: 0,
        merchant: CONST.TRANSACTION.PARTIAL_TRANSACTION_MERCHANT,
        iouRequestType: CONST.IOU.REQUEST_TYPE.SCAN,
        pendingAction: CONST.RED_BRICK_ROAD_PENDING_ACTION.ADD,
        errors: {1: 'Failed to create expense'},
        receipt,
    };
    const action: ReportAction = {
        ...buildOptimisticIOUReportAction({...actionParams, type: CONST.IOU.REPORT_ACTION_TYPE.SPLIT, amount: 0}),
        errors: getReceiptError(receipt, receipt.filename, true, undefined, CONST.IOU.ACTION_PARAMS.START_SPLIT_BILL),
    };
    return {transaction, action};
}

async function renderTransactionPreview(transaction: Transaction, action: ReportAction = iouAction) {
    await Onyx.set(`${ONYXKEYS.COLLECTION.TRANSACTION}${transaction.transactionID}`, transaction);
    return renderStoredPreview(transaction.transactionID, action);
}

async function renderStoredPreview(transactionID: string, action: ReportAction) {
    const openPreview = jest.fn();
    render(
        <ComposeProviders components={[OnyxListItemProvider, LocaleContextProvider, CurrencyListContextProvider]}>
            <TransactionPreview
                action={action}
                chatReport={undefined}
                reportID={IOU_REPORT_ID}
                iouReportID={IOU_REPORT_ID}
                transactionID={transactionID}
                isBillSplit={isSplitBillAction(action)}
                isTrackExpense={false}
                transactionPreviewWidth={300}
                shouldShowPayerAndReceiver
                onPreviewPressed={openPreview}
            />
        </ComposeProviders>,
    );
    await waitForBatchedUpdatesWithAct();
    return openPreview;
}

describe('TransactionPreview accessibility label', () => {
    beforeAll(() => {
        Onyx.init({keys: ONYXKEYS});
    });

    beforeEach(async () => {
        await Onyx.set(`${ONYXKEYS.COLLECTION.REPORT}${IOU_REPORT_ID}`, iouReport);
        await waitForBatchedUpdatesWithAct();
    });

    afterEach(async () => {
        cleanup();
        await Onyx.clear();
        await waitForBatchedUpdatesWithAct();
    });

    it('reads the amount the card shows', async () => {
        // Given an ordinary expense whose card shows its amount
        // When the card renders
        await renderTransactionPreview(baseTransaction);

        // Then its label includes the amount
        expect(screen.getByLabelText(/^Coffee Shop, \$50\.00, /)).toBeOnTheScreen();
    });

    it('skips the amount while a distance route is still loading', async () => {
        // Given a distance expense whose route hasn't loaded, so the card shows "Pending..." instead of an amount
        // When the card renders
        await renderTransactionPreview({...baseTransaction, amount: 0, pendingFields: {waypoints: CONST.RED_BRICK_ROAD_PENDING_ACTION.UPDATE}});

        // Then its label doesn't read a "$0.00" the card doesn't show
        expect(screen.queryByLabelText(/\$0\.00/)).not.toBeOnTheScreen();
    });

    it('skips the amount after a failed scan', async () => {
        // Given a scan that failed, so the card shows no amount
        // When the card renders
        await renderTransactionPreview({
            ...baseTransaction,
            amount: 0,
            iouRequestType: CONST.IOU.REQUEST_TYPE.SCAN,
            receipt: {state: CONST.IOU.RECEIPT_STATE.SCAN_FAILED},
        });

        // Then its label doesn't read a "$0.00" the card doesn't show
        expect(screen.queryByLabelText(/\$0\.00/)).not.toBeOnTheScreen();
    });

    it('announces a failed split upload and lets the user save the original receipt', async () => {
        // Given a DM and the same network failure setting as Account > Troubleshoot
        const source = 'blob:https://example.com/current';
        const login = 'sender@example.com';
        ReceiptStorage.retain(source);
        await Onyx.set(ONYXKEYS.SESSION, {accountID: 1, email: login});
        await Onyx.set(`${ONYXKEYS.COLLECTION.REPORT}${IOU_REPORT_ID}`, {
            reportID: IOU_REPORT_ID,
            type: CONST.REPORT.TYPE.CHAT,
            participants: {1: {notificationPreference: CONST.REPORT.NOTIFICATION_PREFERENCE.ALWAYS}, 2: {notificationPreference: CONST.REPORT.NOTIFICATION_PREFERENCE.ALWAYS}},
        });
        await Onyx.merge(ONYXKEYS.NETWORK, {shouldFailAllRequests: true});
        await waitForBatchedUpdatesWithAct();

        // When a scan split fails, render the transaction and action written by StartSplitBill
        try {
            startSplitBill({
                isFirstSplitInBatch: true,
                getCurrencyDecimals: getCurrencyDecimalsLocal,
                participants: [{accountID: 2, login: 'recipient@example.com'}],
                currentUserLogin: login,
                currentUserAccountID: 1,
                existingSplitChatReportID: IOU_REPORT_ID,
                comment: '',
                currency: CONST.CURRENCY.USD,
                receipt: {source, name: 'receipt.jpg'},
                category: undefined,
                tag: undefined,
                taxCode: '',
                taxAmount: 0,
                quickAction: undefined,
                policyRecentlyUsedCurrencies: [],
                policyRecentlyUsedTags: undefined,
                participantsPolicyTags: {},
                delegateAccountID: undefined,
                formatPhoneNumber: TestHelper.formatPhoneNumber,
            });
            await waitForNetworkPromises();
        } finally {
            await Onyx.merge(ONYXKEYS.NETWORK, {shouldFailAllRequests: false});
        }
        const actions = await getOnyxValue(`${ONYXKEYS.COLLECTION.REPORT_ACTIONS}${IOU_REPORT_ID}`);
        const action = Object.values(actions ?? {}).find(isSplitBillAction);
        const transactionID = action && getOriginalMessage(action)?.IOUTransactionID;
        if (!action || !transactionID) {
            throw new Error('Expected a split action linked to a transaction');
        }
        const openPreview = await renderStoredPreview(transactionID, action);
        expect(screen.getByRole(CONST.ROLE.ALERT)).toHaveTextContent('Upload failed. Save your receipt to keep it.');
        expect(screen.getByLabelText('Scanning…')).toBeOnTheScreen();
        fireEvent.press(screen.getByRole(CONST.ROLE.BUTTON, {name: 'Save'}));

        // Then Save downloads the original file without opening the split
        expect(downloadAttachmentFile).toHaveBeenCalledWith(expect.any(Function), source, 'receipt.jpg', false);
        expect(openPreview).not.toHaveBeenCalled();
        expect(screen.queryByText('Try again')).not.toBeOnTheScreen();
    });

    it('still reports the upload error after a reload without offering to save an expired URL', async () => {
        // Given a persisted split whose object URL belongs to an earlier browser session
        const {transaction, action} = createFailedSplit('blob:https://example.com/expired');

        // When the chat reopens
        await renderTransactionPreview(transaction, action);

        // Then the error remains accessible without a broken Save button
        expect(screen.getByRole(CONST.ROLE.ALERT)).toHaveTextContent('There was an error uploading your receipt.');
        expect(screen.queryByRole(CONST.ROLE.BUTTON, {name: 'Save'})).not.toBeOnTheScreen();
    });

    it.each([
        {change: 'assigns a receipt ID before scanning', receipt: {receiptID: 1}},
        {change: 'starts scanning', receipt: {state: CONST.IOU.RECEIPT_STATE.SCANNING}},
    ])('removes the upload warning when the server $change even if the action still has an error', async ({receipt}) => {
        // Given a lost response that left a local error on the split action
        const {transaction, action} = createFailedSplit('blob:https://example.com/lost-response');
        await renderTransactionPreview(transaction, action);
        expect(screen.getByRole(CONST.ROLE.ALERT)).toBeOnTheScreen();

        // When only the receipt changes because the server received the file
        await act(async () => {
            await Onyx.merge(`${ONYXKEYS.COLLECTION.TRANSACTION}${TRANSACTION_ID}`, {receipt});
        });

        // Then the card still announces the real scan without the obsolete upload failure
        expect(screen.getByLabelText('Scanning…')).toBeOnTheScreen();
        expect(screen.queryByRole(CONST.ROLE.ALERT)).not.toBeOnTheScreen();
    });

    it('does not offer the previous receipt after the file changes on the same transaction', async () => {
        // Given the failed file is still available locally
        const source = 'blob:https://example.com/previous';
        ReceiptStorage.retain(source);
        const {transaction, action} = createFailedSplit(source);

        // When the transaction references a different receipt but the action still has the old error
        await renderTransactionPreview({...transaction, receipt: {...transaction.receipt, source: 'blob:https://example.com/replacement'}}, action);

        // Then this card never offers the wrong file for download
        expect(screen.queryByRole(CONST.ROLE.ALERT)).not.toBeOnTheScreen();
        expect(screen.queryByRole(CONST.ROLE.BUTTON, {name: 'Save'})).not.toBeOnTheScreen();
    });

    it('offers the current receipt when an older failure is still on the action', async () => {
        // Given two upload failures merged onto the same action
        const source = 'blob:https://example.com/current-retry';
        ReceiptStorage.retain(source);
        const {transaction, action} = createFailedSplit(source);
        const olderError = getReceiptError({source: 'blob:https://example.com/old'}, 'old.jpg', true, 1, CONST.IOU.ACTION_PARAMS.START_SPLIT_BILL);

        // When the older failure appears first
        await renderTransactionPreview(transaction, {...action, errors: Object.assign({}, olderError, action.errors)});

        // Then the stale entry cannot hide the current error or provide the wrong file
        fireEvent.press(screen.getByRole(CONST.ROLE.BUTTON, {name: 'Save'}));
        expect(downloadAttachmentFile).toHaveBeenCalledWith(expect.any(Function), source, transaction.receipt?.filename, false);
    });

    it('leaves the rejection to the chat row when it already has a text error', async () => {
        // Given the server supplied a reason alongside the local upload error
        const {transaction, action} = createFailedSplit('blob:https://example.com/rejected');
        const errors = Object.assign({}, action.errors, {server: 'Receipt is missing'});

        // When the split preview renders inside the row that displays this reason
        await renderTransactionPreview(transaction, {...action, errors});

        // Then the preview adds no second alert for the same failure
        expect(screen.queryByRole(CONST.ROLE.ALERT)).not.toBeOnTheScreen();
    });
});
