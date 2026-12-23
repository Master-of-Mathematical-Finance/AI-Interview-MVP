-- Issue #276: these bank rows need something the student is never shown: code, a table,
-- or the question asked before them. 20261220000000_askable_questions.sql missed them.
-- They stay in the bank, but are never picked for a mock interview.
update public.questions set askable = false
where slug in (
  'iq-bmo-capital-markets-016',  -- From the setup of the previous question; ...
  'iq-cortland-credit-046',      -- How familiar with OOP? (given a class definition and a main, ...)
  'iq-manulife-081',             -- Given a Python code snippet, explain what the output would be.
  'iq-manulife-083',             -- Follow-up: ... the simplest way to perform this operation?
  'iq-manulife-085',             -- Explain what a given code snippet does and what method it uses.
  'iq-national-bank-088',        -- Given a table of credit data, write code using SQL or SAS.
  'iq-optrust-115',              -- ... why the asset classes you mentioned provide protection ...
  'iq-rbc-235'                   -- Given a Python function and its inputs, describe or write its outputs.
);
