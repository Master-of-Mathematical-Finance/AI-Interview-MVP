-- Issue #88: some bank rows are notes about a round, not questions anyone can answer
-- ("Resume-based questions.", "Brainteasers (not recorded)"). They stay in the bank,
-- because they are real MMF records shown on the Interview questions page, but they
-- must never be asked in a mock interview. The backend uses this flag (#89).

alter table public.questions
  add column askable boolean not null default true;

comment on column public.questions.askable is
  'False for note-style rows (a round''s description, a prompt that was not recorded). '
  'They stay in the bank but are never picked for a mock interview.';

-- The reviewed list of note-style rows. Each is a description of what a round covered,
-- needs material the app doesn't have (slides, a project brief), or was not recorded.
update public.questions set askable = false
where slug in (
  'iq-bmo-capital-markets-008',          -- Resume and Behavioral questions
  'iq-bmo-global-asset-management-030',  -- SQL (Live Coding)
  'iq-cibc-capital-markets-034',         -- All resume, background, ... related questions.
  'iq-cibc-capital-markets-040',         -- Head of research will let you know what project ...
  'iq-manulife-074',                     -- Other general questions related to work eligibility ...
  'iq-manulife-076',                     -- In-depth questions about previous work experience ...
  'iq-manulife-077',                     -- Detailed follow-up questions based on ... the resume.
  'iq-omers-101',                        -- Resume related questions
  'iq-omers-103',                        -- Given two slides, find out potential mistakes ...
  'iq-optrust-117',                      -- Behavioral and resume-based questions.
  'iq-optrust-123',                      -- Questions about resume and background
  'iq-optrust-126',                      -- Questions about courses took at MMF.
  'iq-optrust-128',                      -- More questions about BS model
  'iq-optrust-130',                      -- Question about Pairs trade
  'iq-picton-investments-170',           -- Dice brainteaser ... (Full question not recorded.)
  'iq-rbc-216',                          -- Resume-based questions and detailed discussion ...
  'iq-rbc-249',                          -- Resume-based questions.
  'iq-rbc-252',                          -- Resume-based questions.
  'iq-rbc-257',                          -- Live coding: ... exact prompts not recorded.
  'iq-rbc-capital-markets-265',          -- Behavioral and resume-based questions.
  'iq-rbc-capital-markets-281',          -- Resume-based questions.
  'iq-rbc-capital-markets-285'           -- Brainteasers (not recorded)
);
