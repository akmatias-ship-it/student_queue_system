# STUDENT QUEUING SYSTEM – MANUAL TEST CASES

## 1. Requirements Traceability

| Requirement ID | Requirement | Priority | Test Cases |
|---|---|---|---|
| FR-01 | Users can log in using email and password | Check CI3 | TC-01, TC-02 |
| FR-02 | Sessions persist and users can log out | Check CI3 | TC-03 |
| FR-03 | Protected routes enforce user roles | Check CI3 | TC-04, TC-05 |
| FR-04 | Students can browse active campus services | Check CI3 | TC-06 |
| FR-05 | Students can join an active service queue | Check CI3 | TC-07 |
| FR-06 | Duplicate active tickets are rejected | Check CI3 | TC-08 |
| FR-07 | Students can only view their own tickets | Check CI3 | TC-09 |
| FR-08 | Students can cancel their own waiting tickets | Check CI3 | TC-10 |
| FR-09 | Staff can view tickets for a selected service | Check CI3 | TC-11 |
| FR-10 | Staff can call the oldest waiting ticket | Check CI3 | TC-12 |
| FR-11 | Staff can update ticket statuses | Check CI3 | TC-13 |
| FR-12 | Administrators can manage campus services | Check CI3 | TC-14, TC-15 |
| FR-13 | User, service, and ticket data persist in MySQL | Check CI3 | TC-16 |
| FR-14 | Successful and failed actions display feedback | Check CI3 | TC-02, TC-08, TC-18 |
| Usability | The system is operable by keyboard and shows visible focus | Check CI3 | TC-17 |

Note: Copy the official priorities from the CI3 Requirements Document. Do not invent priority values.

## 2. Test Accounts

| Role | Email | Password |
|---|---|---|
| Administrator | admin@campus.local | admin123 |
| Queue Staff | staff@campus.local | staff123 |
| Student 1 | student@campus.local | student123 |
| Student 2 | student2@test.local | student2pass |

Use these only if they match the accounts configured in your test database.

## 3. Manual Test Cases

### TC-01: Student Login

**Category:** Functional  
**Precondition:** Student 1 exists.

**Steps:**
1. Open `/login`.
2. Enter `student@campus.local`.
3. Enter `student123`.
4. Click Login.

**Expected Result:** The user is authenticated and redirected to `/dashboard`.

**Actual Result:** Record the actual page displayed after login.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-01.png`

### TC-02: Invalid Login

**Category:** Negative  
**Precondition:** Student 1 exists.

**Steps:**
1. Open `/login`.
2. Enter `student@campus.local`.
3. Enter `wrongpassword123`.
4. Click Login.

**Expected Result:** Login is rejected and `Invalid email or password.` is displayed.

**Actual Result:** Record the actual error message or behavior.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-02.png`

### TC-03: Logout and Session Protection

**Category:** Functional  
**Precondition:** Student 1 is logged in.

**Steps:**
1. Click Logout.
2. Open `/dashboard` directly.

**Expected Result:** The user is redirected to `/login` and cannot access the protected dashboard.

**Actual Result:** Record the actual result.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-03.png`

### TC-04: Student Accesses Staff Queue

**Category:** Security  
**Precondition:** Student 1 is logged in.

**Steps:**
1. Enter `/queue/staff` in the address bar.
2. Press Enter.

**Expected Result:** HTTP 403 is returned and the access-denied page is displayed.

**Actual Result:** Record the actual access response.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-04.png`

### TC-05: Staff Accesses Admin Services

**Category:** Security  
**Precondition:** Queue Staff is logged in.

**Steps:**
1. Enter `/admin/services` in the address bar.
2. Press Enter.

**Expected Result:** HTTP 403 is returned and the administrator service page is not displayed.

**Actual Result:** Record the actual access response.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-05.png`

### TC-06: Browse Active Services

**Category:** Functional  
**Precondition:** Student 1 is logged in; Registrar, Cashier, and Student Affairs are active.

**Steps:**
1. Open `/dashboard`.
2. Inspect the available services.

**Expected Result:** Registrar, Cashier, and Student Affairs are displayed and available.

**Actual Result:** Record the services displayed.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-06.png`

### TC-07: Join an Active Queue

**Category:** Functional  
**Precondition:** Student 1 is logged in and has no active Registrar ticket today.

**Steps:**
1. Open `/dashboard`.
2. Select Registrar.
3. Submit the join-queue form.

**Expected Result:** A waiting Registrar ticket is created and a ticket number is displayed.

**Actual Result:** Record the generated ticket number and status.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-07.png`

### TC-08: Reject Duplicate Active Ticket

**Category:** Negative  
**Precondition:** Student 1 already has a waiting Registrar ticket today.

**Steps:**
1. Open `/dashboard`.
2. Attempt to join Registrar again.

**Expected Result:** The duplicate is rejected and error feedback is displayed; no second active ticket is inserted.

**Actual Result:** Record the displayed message and whether another ticket was created.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-08.png`

### TC-09: View Only Personal Tickets

**Category:** Security  
**Precondition:** Student 1 and Student 2 each have at least one ticket.

**Steps:**
1. Log in as Student 2.
2. Open `/queue/mine`.

**Expected Result:** Only Student 2 tickets are displayed; Student 1 tickets are absent.

**Actual Result:** Record the tickets displayed.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-09.png`

### TC-10: Prevent Cross-Account Cancellation

**Category:** Security  
**Precondition:** Student 1 owns a waiting ticket; Student 2 is logged in.

**Steps:**
1. While logged in as Student 2, submit a POST cancellation for Student 1's ticket ID.
2. Check the database.

**Expected Result:** The cancellation is rejected and Student 1's ticket remains waiting.

**Actual Result:** Record the response and database ticket status.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-10.png`

### TC-11: Staff Views Selected Service Queue

**Category:** Functional  
**Precondition:** Queue Staff is logged in; Registrar has tickets today.

**Steps:**
1. Open `/queue/staff`.
2. Select Registrar.

**Expected Result:** Today's Registrar tickets and statuses are displayed.

**Actual Result:** Record the tickets and statuses displayed.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-11.png`

### TC-12: Call Oldest Waiting Ticket

**Category:** Functional  
**Precondition:** Queue Staff is logged in; two Registrar tickets have different waiting creation times.

**Steps:**
1. Open `/queue/staff`.
2. Select Registrar.
3. Click Call Next.

**Expected Result:** The oldest waiting ticket becomes called and `called_at` and `called_by` are populated.

**Actual Result:** Record the ticket called and its updated status.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-12.png`

### TC-13: Update Ticket Status

**Category:** Functional  
**Precondition:** Queue Staff is logged in; a ticket is called.

**Steps:**
1. Open `/queue/staff`.
2. Select the ticket.
3. Choose completed.
4. Submit.

**Expected Result:** The ticket status is completed and the database value is persisted.

**Actual Result:** Record the displayed status and database value.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-13.png`

### TC-14: Create a Campus Service

**Category:** Functional  
**Precondition:** Administrator is logged in.

**Steps:**
1. Open `/admin/services`.
2. Enter name `Laboratory Testing`.
3. Enter description `Temporary service for CCIT 106 testing.`
4. Submit.

**Expected Result:** The new service is inserted and appears in the service list.

**Actual Result:** Record whether the service was created and displayed.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-14.png`

### TC-15: Reject Service Name Below Minimum

**Category:** Boundary  
**Precondition:** Administrator is logged in.

**Steps:**
1. Open `/admin/services`.
2. Enter name `A`.
3. Submit.

**Expected Result:** `Name must be 2–100 characters.` is displayed and no service is inserted.

**Actual Result:** Record the validation message and database result.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-15.png`

### TC-16: Ticket Data Persists After Refresh

**Category:** Functional  
**Precondition:** Student 1 has an existing ticket.

**Steps:**
1. Open `/queue/mine`.
2. Record ticket number and status.
3. Refresh the page.

**Expected Result:** The same ticket number and status remain displayed.

**Actual Result:** Record the ticket number and status before and after refreshing.  
**Result:** To be recorded  
**Evidence:** `docs/evidence/TC-16.png`

### TC-17: Keyboard-Only Login

**Category:** Accessibility  
**Precondition:** Student 1 exists and is logged out.

**Steps:**
1. Open `/login`.
2. Use Tab to move through fields.
3. Enter the exact credentials.
4. Submit with