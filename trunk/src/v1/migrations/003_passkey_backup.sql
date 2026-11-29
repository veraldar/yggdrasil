-- v1.1 M4: a passkey's backup flags (WebAuthn BE / BS). Read at registration, `backed_up` updated at
-- each sign-in. NULL = a passkey from before v1.1 (unknown until its next sign-in).
ALTER TABLE passkeys ADD COLUMN backup_eligible INTEGER;
ALTER TABLE passkeys ADD COLUMN backed_up INTEGER;
