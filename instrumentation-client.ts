import * as Sentry from "@sentry/nextjs";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

// Opt-in: no DSN → Sentry stays off (no fake DSN, no 100% tracing).
if (dsn) {
  Sentry.init({ dsn, tracesSampleRate: 0.1, debug: false });
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
