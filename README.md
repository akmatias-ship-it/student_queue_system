# Student Queuing System

A campus queue web application built with Node.js, Express, EJS, and MySQL for the Campus System – Round 1 midterm project.

## Team members

- Member 1: Atos, Danielle Cherisse M.
- Member 2: Matias, Akia Joshua S.
- Member 3: Molina, Jhazmine T.

## Features

- Login/logout with server-side sessions, bcrypt password hashing, and email-or-username sign-in
- Role-based student, staff, and administrator access
- Student self-registration with email verification and administrator approval
- Admin account search, account-status controls, profile edits, activity history, and one-time setup invitations
- Administrator-created student, staff, and admin accounts; admin access levels distinguish account and reports administrators
- CSV account-import preview, duplicate checks, transactional import, and invitation links (student/staff only)
- Single-use password reset/setup links, login timestamps, and forced session invalidation on account changes
- Active service list, join queue, ticket number, and ticket history
- Prevent duplicate active tickets for the same service/day
- Student cancellation of waiting tickets
- Staff queue view, call-next action, and ticket status updates
- Admin service creation and activation/deactivation
- Admin deletion for unused non-core services; Cashier, Registrar, and Student Affairs are protected
- Student appointment calendar, booking, history, cancellation, and rescheduling
- Staff appointment review, check-in to the existing queue, and completion/no-show updates
- Admin appointment schedules, date exceptions, office reports, and in-app notices
- MySQL persistence and basic automated utility tests

## Technologies

Node.js, Express, EJS, MySQL, HTML, CSS, JavaScript, bcryptjs, dotenv, express-session, Git, GitHub.

## Setup

Prerequisites: Node.js 20+ and MySQL 8+ or compatible MariaDB.

```bash
npm install
```

Copy `.env.example` to `.env`, update the database credentials, and use a long random `SESSION_SECRET`. Never commit `.env`.

Create the schema with the MySQL CLI:

```bash
mysql -u root -p < database/schema.sql
```

Or execute `database/schema.sql` in MySQL Workbench. Then seed demo accounts/services and run the app:

```bash
mysql -u root -p student_queuing_system < database/migrations/001_appointments.sql
mysql -u root -p student_queuing_system < database/migrations/002_user_accounts.sql
mysql -u root -p student_queuing_system < database/migrations/003_account_import_username.sql
npm run db:seed
npm run dev
```

The migrations are additive, one-time migrations; run them in order after the base schema. No weekly office hours are preconfigured: students will see every date as unavailable until an administrator creates at least one active service/day schedule at **Appointment schedules**. Staff assigned to a service can then enable/disable their configured weekdays and set date-specific open/closed overrides from **Availability**. Administrators can configure weekly hours, slot duration/capacity, approval, staff assignment, and date exceptions. Students can still join the walk-in queue without an appointment. An appointment enters the existing queue only when authorized staff check the student in on the appointment date.

Account verification and password-reset email require SMTP settings in `.env`: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, and the public application origin in `APP_BASE_URL`. Without SMTP configured, public registration is safely unavailable. Administrator-created accounts and CSV imports still work; the administrator receives the one-time setup links on screen for delivery through an approved channel. Do not copy those links into logs or tickets. Student registrations remain pending until email verification and administrator approval; staff/admin invitations become active after the recipient sets a password. Account imports accept up to 100 CSV rows and never accept passwords.

The first administrator from the existing database is migrated as a super administrator. Super administrators can create administrator accounts and manage administrator-level assignments. Account administrators can manage student/staff accounts; reports administrators do not receive user-management access. Existing accounts are kept active and their existing sign-in state is preserved by the migration.

Administrators may delete custom services only when they have no queue-ticket or appointment history. **Cashier, Registrar, and Student Affairs cannot be deleted**; services with history can still be deactivated.

### Appointment routes

- `GET /appointments` — student calendar and appointment history
- `GET /appointments/availability?service_id=ID&date=YYYY-MM-DD` — available times as JSON
- `POST /appointments` — submit a booking (approval may be required by the schedule)
- `POST /appointments/:id/cancel` and `POST /appointments/:id/reschedule` — student-owned appointment changes
- `GET /appointments/staff` — staff's authorized daily, weekly, or monthly office schedule
- `GET /appointments/staff/availability` — staff/admin weekly and date-specific availability controls
- `POST /appointments/staff/schedules/:id/toggle` and `POST /appointments/staff/exceptions` — assigned staff availability changes
- `GET /appointments/:id` — appointment detail and audit history (owner or authorized office staff)
- `POST /appointments/:id/status` and `POST /appointments/:id/check-in` — staff appointment workflow and queue check-in
- `GET /appointments/admin` — administrator schedule and exception configuration
- `GET /appointments/reports` — administrator appointment and walk-in statistics

### Account routes

- `GET /register` and `POST /register` — student self-registration (requires SMTP verification delivery)
- `GET /verify-email/:token` — verify a pending student's email
- `GET /admin/users` — account search, filters, and pagination (account administrators and super administrators)
- `GET/POST /admin/users/new` — create an invited student, staff, or (super administrator only) administrator account
- `GET /admin/users/:id` and `POST /admin/users/:id/status` — account details, activity history, approvals, suspension, and reactivation
- `GET /admin/users/import` and `POST /admin/users/import/preview` — preview and validate student/staff CSV data
- `POST /admin/users/import/:batchId/confirm` — transactionally import valid rows and issue setup links
- `GET /forgot-password`, `POST /forgot-password`, and `/reset-password/:token` — email password reset

Open http://localhost:3000. `npm start` runs the app without nodemon.

## Demo accounts

| Role    | Email                | Username | Password    |
| ------- | -------------------- | -------- | ----------- |
| Admin   | admin@campus.local   | admin    | admin123    |
| Staff   | staff@campus.local   | staff    | staff123    |
| Student | student@campus.local | student  | student123  |

Local demo credentials only. Change them before any real deployment.

## Testing

Run `npm test`. Follow `docs/testing/test-cases.md` for the CCIT 106 test set, `docs/testing/defect-log.md` for failures, and `docs/testing/triage.md` for triage and recap answers. Utility tests do not replace testing against a configured MySQL server.

The seed creates a second invented student account for cross-account testing:

- Student 2: `student2@test.local` / `student2pass`

## Project structure

`app.js`, `config/`, `database/`, `docs/`, `middleware/`, `public/`, `routes/`, `tests/`, `utils/`, `views/`.

## Known limitations

No live public display, QR check-in, SMS alerts, or production-grade rate limiting. Account verification/reset email depends on the SMTP provider configured by the operator. Appointment reminders are shown in-app when a student visits their appointment page during the 24 hours before a confirmed booking; there is no background notification scheduler. The simple ticket count is a classroom prototype; production should use a transaction-safe sequence generator. This starter has not been verified on your local MySQL setup.

## AI assistance disclosure

AI assistance was used to draft starter code and documentation. The team is responsible for reviewing, modifying, testing, understanding, and accurately disclosing AI-assisted work.

## Troubleshooting

- **Database connection error:** Make sure MySQL is running and the database credentials in `.env` are correct.
- **Missing environment variables:** Check that you copied `.env.example` to `.env` and filled in the required values.
- **Port already in use:** Stop the other application using port 3000 or configure the app to use another available port.
- **Dependencies missing:** Run `npm install` in the project folder.
- **Tests failing:** Run `npm test` and review the error messages before troubleshooting.


## License

MIT; see `LICENSE`.
