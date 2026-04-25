// Ensures REVENUECAT_PROJECT_ID is set before access.ts captures it at
// module-load time. Tests assume a non-empty value so the RC lookup
// branch is exercised; the actual SDK call is mocked per test.
process.env.REVENUECAT_PROJECT_ID =
  process.env.REVENUECAT_PROJECT_ID || "test-project";
