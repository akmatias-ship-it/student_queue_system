ALTER TABLE account_import_rows
  ADD COLUMN username VARCHAR(80) NULL AFTER email;
