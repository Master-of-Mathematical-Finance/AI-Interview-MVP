-- The MMF question bank (issue #53): real interview questions by firm, role and round,
-- the mock-interview list and the brain teasers, grouped into topic tracks.
-- The content itself is inserted by the next migration (generated from supabase/content).

-- Questions -----------------------------------------------------------------

alter table public.questions
  -- Stable id from the source files, e.g. iq-aon-001, mq-quant-120, bt-monty-hall.
  add column slug text unique,
  -- interview: asked at a named firm; mock: the mock-interview list; brainteaser: the
  -- classics page; practice: older sample questions.
  add column source text not null default 'practice'
    check (source in ('interview', 'mock', 'brainteaser', 'practice')),
  add column firm text,
  add column role text,
  add column round text,
  -- Short name shown for brain teasers.
  add column title text,
  -- Shown to students on request (brain teasers). reference_answer and rubric stay private.
  add column hint text,
  add column solution text;

-- Bank questions are not graded by difficulty.
alter table public.questions alter column difficulty drop not null;

create index questions_source_idx on public.questions (source);
create index questions_firm_idx on public.questions (firm) where firm is not null;

-- Tracks --------------------------------------------------------------------

alter table public.tracks drop constraint tracks_kind_check;
alter table public.tracks add constraint tracks_kind_check
  check (kind in ('role', 'firm', 'topic'));
alter table public.tracks add column position integer not null default 0;

insert into public.tracks (slug, name, kind, description, position) values
  ('mixed', 'Mixed', 'topic', 'A bit of everything', 0),
  ('behavioral', 'Behavioural', 'topic', 'Fit, motivation, teamwork', 1),
  ('markets', 'Markets', 'topic', 'Rates, FX, the news', 2),
  ('finance', 'Finance', 'topic', 'Bonds, pricing, valuation', 3),
  ('investments', 'Investments & Portfolio', 'topic', 'Portfolios and risk', 4),
  ('quant', 'Quant', 'topic', 'Probability, stats, options', 5),
  ('coding', 'Coding', 'topic', 'Python and algorithms', 6),
  ('brainteasers', 'Brain teasers', 'topic', 'Puzzles and estimates', 7);

-- Sample questions are not real MMF content: take them out of every track. The rows
-- stay, because past sessions may refer to them.
delete from public.track_questions tq
using public.questions q
where q.id = tq.question_id and q.is_placeholder;
