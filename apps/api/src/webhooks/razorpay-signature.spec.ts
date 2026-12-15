import { verifyRazorpaySignature, signRazorpayBody } from './razorpay-signature.js';

describe('verifyRazorpaySignature', () => {
  const secret = 'whsec_test_secret';
  const body = JSON.stringify({ event: 'payment.captured' });

  it('accepts a correct signature', () => {
    expect(verifyRazorpaySignature(body, signRazorpayBody(body, secret), secret)).toBe(true);
  });
  it('rejects tampered bodies, wrong secrets, and missing or malformed signatures', () => {
    const sig = signRazorpayBody(body, secret);
    expect(verifyRazorpaySignature(body + ' ', sig, secret)).toBe(false);
    expect(verifyRazorpaySignature(body, sig, 'other_secret_value')).toBe(false);
    expect(verifyRazorpaySignature(body, undefined, secret)).toBe(false);
    expect(verifyRazorpaySignature(body, 'abc', secret)).toBe(false);
    expect(verifyRazorpaySignature(body, '', secret)).toBe(false);
  });
});
