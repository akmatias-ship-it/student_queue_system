# Mutation Check

## Mutation Testing Results

| Mutation | Deliberate Change | Test That Failed | Screenshot | Restored? |
|---|---|---|---|---|
| M1 – Validation | Changed the minimum service-name length condition from `< 2` to `< 1` in `lib/validation.js`. | `rejects a one-character name` and `returns the required boundary error message` | `M1.png` | Yes |
| M2 – Ownership | Changed the ticket cancellation SQL ownership condition from `AND` to `OR` in `routes/queue.js`. | `prevents Student 2 from cancelling Student 1 ticket` | `M2.png` | Yes |
| M3 – Role Authorization | Replaced `requireRole('admin', 'staff')` with a middleware that bypasses role validation in `routes/queue.js`. | `returns 403 when a student opens the staff queue` | `M3.png` | Yes |

## Mutation Results

- **M1:** Two validation tests failed when the minimum service-name length was reduced from two characters to one.
- **M2:** The ownership test failed because Student 2 was able to cancel Student 1's ticket. The expected status was `waiting`, but the actual status became `cancelled`.
- **M3:** The role authorization test failed because the student received HTTP 200 instead of the expected HTTP 403 when accessing `/queue/staff`.

## Conclusion

All three deliberate mutations were successfully detected by the automated test suite. Each corresponding test demonstrated that the system's validation, ticket ownership protection, and role-based access control are properly tested.

All original source code changes were restored after each mutation test. The screenshots provide evidence of the failed test results.
