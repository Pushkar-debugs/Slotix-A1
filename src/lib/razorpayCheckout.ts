/**
 * Official Razorpay Checkout.js loader & modal wrapper (Test Mode).
 *
 * Security notes:
 * - Only receives public keyId (rzp_test_*) and server-created orderId from Express backend.
 * - Never receives RAZORPAY_KEY_SECRET or marks bookings paid on the client.
 * - Returns signed Razorpay checkout response to be verified strictly on the backend.
 */

import { formatCurrency } from '../utils/format';

export interface RazorpayOrderPublicData {
  paymentId: number;
  bookingId: number;
  bookingRef: string;
  amountCents: number;
  currency: string;
  gateway: 'razorpay';
  mode: 'test' | 'live' | 'live_blocked' | 'unconfigured';
  gatewayConfigured: boolean;
  razorpayOrderId: string | null;
  razorpayKeyId: string | null;
  gatewayError?: string | null;
  missingConfig?: string[];
}

export interface RazorpayCheckoutResult {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

interface RazorpayWindow extends Window {
  Razorpay?: new (options: Record<string, unknown>) => {
    open: () => void;
    close: () => void;
    on: (event: string, handler: (resp: { error?: { description?: string } }) => void) => void;
  };
}

let scriptPromise: Promise<void> | null = null;

function loadRazorpayCheckoutScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Razorpay Checkout is only available in a browser.'));
  }
  const win = window as RazorpayWindow;
  if (win.Razorpay) {
    return Promise.resolve();
  }
  if (!scriptPromise) {
    scriptPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        scriptPromise = null;
        reject(new Error('Unable to load Razorpay Checkout script. Check network access.'));
      };
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

export async function openRazorpayTestCheckout(params: {
  keyId: string;
  orderId: string;
  amountSubunits: number;
  currency: string;
  bookingRef: string;
  facilityName: string;
  customerEmail?: string;
  customerName?: string;
  customerPhone?: string;
}): Promise<RazorpayCheckoutResult> {
  await loadRazorpayCheckoutScript();
  const win = window as RazorpayWindow;
  if (!win.Razorpay) {
    throw new Error('Razorpay Checkout failed to initialize.');
  }

  return new Promise<RazorpayCheckoutResult>((resolve, reject) => {
    const rzp = new win.Razorpay!({
      key: params.keyId,
      amount: params.amountSubunits,
      currency: params.currency.toUpperCase(),
      name: 'Slotix AI Parking',
      description: `Reservation ${params.bookingRef} · ${params.facilityName} · ${formatCurrency(params.amountSubunits, params.currency)}`,
      order_id: params.orderId,
      prefill: {
        name: params.customerName || '',
        email: params.customerEmail || '',
        contact: params.customerPhone || '',
      },
      // Standard Razorpay instruments only. No test-instrument instructions are
      // shown to the payer; test-mode identity stays a subtle merchant-level
      // detail rather than part of the payment experience.
      retry: { enabled: true },
      theme: {
        color: '#1CD4C6',
      },
      modal: {
        ondismiss: () => {
          reject(new Error('Payment was cancelled before it completed.'));
        },
      },
      handler: (response: RazorpayCheckoutResult) => {
        if (
          !response?.razorpay_order_id ||
          !response?.razorpay_payment_id ||
          !response?.razorpay_signature
        ) {
          reject(new Error('Incomplete payment verification response received from Razorpay.'));
          return;
        }
        resolve(response);
      },
    });

    rzp.on('payment.failed', (failure) => {
              reject(
          new Error(failure?.error?.description || 'The payment did not go through.')
        );
    });

    rzp.open();
  });
}
