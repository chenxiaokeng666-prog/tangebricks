# Stripe contract fixtures

**A documented sample, not a live recording.** `payment_intent.succeeded.json` is written from the event shape in
Stripe's public API documentation. The tests replace its ids, sign it with a test-only endpoint secret (`whsec_test_...`,
never a real one) in Stripe's `Stripe-Signature` scheme (`t=<seconds>,v1=<hex HMAC-SHA256 of "t.body">`), and deliver it
to the routes. No test or script sends anything to Stripe; the payment intents API is a fake behind an injected fetch
(`test/configured-payment-gateway.test.ts`).

A live Stripe test-mode check is an optional owner step and is not part of story 3.6.
