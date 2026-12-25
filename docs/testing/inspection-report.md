# SOURCE CODE INSPECTION REPORT

**Repository:** https://github.com/francinejoy06/student-queueing-system  
**Branch:** main  
**Commit:** To be confirmed  
**Date of Inspection:** December 20, 2026  
**Duration:** To be completed

**Author:** __________________________  
**Reader:** __________________________  
**Inspector:** _______________________  
**Recorder:** _______________________  
**Moderator:** ______________________

## I. OBJECTIVE OF THE INSPECTION

The purpose of this source code inspection is to evaluate the quality, security, organization, and reliability of the Student Queueing System developed by the counterpart group. The inspection focuses on identifying good coding practices, possible vulnerabilities, and areas that need improvement based on the prescribed source code inspection checklist.

## II. SCOPE OF INSPECTION

The inspection covered the publicly available source code, application configuration, database queries, authentication and authorization middleware, input validation, views, automated test files, and project documentation.

## III. SOURCE CODE INSPECTION CHECKLIST

| No. | Inspection Criteria | Findings / Observations | Status |
|---|---|---|---|
| 1 | Parameterized SQL Queries | The queue model uses parameterized queries with placeholders (?) and separate values when handling database operations. This helps prevent SQL injection through user-supplied values. | Compliant |
| 2 | Escaped Output | The student dashboard uses EJS escaped output tags (`<%=`) when displaying user-related information, such as names, ticket numbers, purposes, and messages. This helps reduce cross-site scripting risks. A complete review of every template is still recommended. | Compliant with recommendation |
| 3 | Server-Side Validation | The system validates registration details, including full name, email address, password length, and password confirmation. Ticket creation also validates office selection and purpose length on the server side. | Compliant |
| 4 | Role and Ownership Checks | Authentication and role middleware restrict access to authorized users. Student ticket editing and cancellation also check ticket ownership and waiting status before updating records. | Compliant |
| 5 | Error Handling | Several controller operations use try-catch blocks and return appropriate error responses when operations fail. However, error handling should be reviewed consistently across all controllers and database operations. | Compliant with recommendation |
| 6 | No Secrets in Source Code or History | The repository's `.gitignore` excludes `.env` and `.env.test`. However, the application contains a fallback session secret (`dev-secret-change-me`) and the README lists sample account credentials. The fallback should not be permitted in production, and the Git history should be checked for previously committed secrets. | Needs improvement |
| 7 | Meaningful Names and No Dead Code | The project uses descriptive file names, such as `studentController.js`, `queueModel.js`, and `validation.js`. A complete dead-code analysis was not performed. | Partially compliant |
| 8 | One-Purpose Functions | Most reviewed functions have identifiable responsibilities, such as retrieving tickets, validating registration information, creating tickets, and checking user permissions. | Compliant |
| 9 | AI-Generated Sections Identified and Tested | The README contains an AI Assistance Disclosure stating that AI tools were used for development guidance, code drafts, documentation, and test suggestions. The team states that it reviewed and tested the outputs. Independent verification of all AI-assisted sections was not possible during this inspection. | Partially compliant |
| 10 | Requirements Traceable to Code and Tests | The README documents system features and requirements, while the project contains separate automated test files for authentication, administration, staff queues, student tickets, health checks, and validation. The complete requirement-to-test mapping still needs verification. | Compliant with recommendation |

## IV. FINDINGS AND RECOMMENDATIONS

### Finding 1: Default Session Secret

**Observation:** The application uses `dev-secret-change-me` as a fallback when the `SESSION_SECRET` environment variable is not configured.

**Recommendation:** Require a strong session secret through environment configuration. The application should fail to start in production if the secret is missing rather than using a predictable fallback.

**Priority:** High

### Finding 2: CSRF Protection

**Observation:** The reviewed application setup does not show CSRF protection middleware. The reviewed student dashboard forms also do not visibly include CSRF tokens.

**Recommendation:** Implement and verify CSRF protection for all state-changing requests, including ticket creation, editing, cancellation, and administrative operations.

**Priority:** High

### Finding 3: Database SSL Certificate Verification

**Observation:** The database connection configuration sets `rejectUnauthorized: false` when SSL is enabled.

**Recommendation:** Use proper database certificate verification in production. Configure a trusted CA certificate and enable certificate validation to help protect database communications.

**Priority:** High

### Finding 4: Content Security Policy

**Observation:** The application configures Helmet security headers but disables its Content Security Policy using `contentSecurityPolicy: false`.

**Recommendation:** Review the application's content requirements and implement an appropriate Content Security Policy to provide an additional layer of protection against cross-site scripting and other content-injection attacks.

**Priority:** Medium

### Finding 5: Git History and Credential Review

**Observation:** The `.gitignore` excludes environment files, but the repository history was not exhaustively examined for previously committed credentials.

**Recommendation:** Review the complete Git history and ensure that no real database passwords, session secrets, or private credentials have been committed. Rotate any exposed credentials immediately.

**Priority:** Medium

## V. STRENGTHS OBSERVED

1. The project has a modular structure separating controllers, models, routes, middleware, and views.
2. Parameterized SQL queries are used in the reviewed database operations.
3. Role-based access control is implemented for students, staff, and administrators.
4. Student ticket ownership is checked before editing or cancellation.
5. Server-side validation is implemented for registration and queue requests.
6. Automated test files are provided for different application functions.
7. The README includes installation instructions, configuration details, system features, known limitations, and an AI assistance disclosure.

## VI. GENERAL RECOMMENDATION

The Student Queueing System demonstrates good practices in application organization, input validation, database query handling, and role-based access control. However, improvements are recommended in session secret management, CSRF protection, database SSL certificate verification, and Content Security Policy configuration.

The development team should address the identified security concerns, conduct additional testing, and maintain updated documentation to improve the application's security, reliability, and maintainability.

## VII. CONCLUSION

Based on the publicly available source code reviewed, the counterpart group's Student Queueing System demonstrates several appropriate software development practices. The inspection also identified security-related areas that require further attention.

The findings and recommendations are intended to help the development team improve the quality and security of the system. Further verification through complete source code review and actual test execution is recommended before considering the inspection fully completed.

**Prepared by:**

__Danielle Cherisse Atos_______________  
Author / Inspector

**Reviewed by:**

_______Akia Joshua Matias_____________________  
Reader / Moderator

**Noted by:**

_______Akia Joshua Matias_____________________  
Recorder