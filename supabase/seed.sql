-- Sample data for local development and tests.
-- Every question here is a PLACEHOLDER (is_placeholder = true): generic practice
-- prompts, not vetted MMF content and not tied to any real firm's interviews.
-- Inline maths in prompts is written as $…$ (KaTeX) for the question bank.

insert into public.tracks (slug, name, kind, description) values
  ('trading', 'Trading', 'role', 'Sales and trading, market-making and options trading interviews.'),
  ('quant-research', 'Quant research', 'role', 'Quantitative research and modelling interviews.'),
  ('risk', 'Risk', 'role', 'Market, credit and model risk interviews.'),
  ('structuring', 'Structuring', 'role', 'Derivatives structuring and pricing interviews.');

insert into public.questions (id, topic, difficulty, prompt, reference_answer, rubric, is_placeholder) values
  ('00000000-0000-0000-0000-00000000a001', 'probability', 2,
   'What is the expected number of fair coin flips needed to see two heads in a row?',
   '6. Condition on the first flips: E = 1/2 (1 + E_H) + 1/2 (1 + E), E_H = 1/2 (1) + 1/2 (1 + E).',
   '["Sets up states or a recursion", "Solves correctly (6)", "Explains reasoning clearly"]', true),
  ('00000000-0000-0000-0000-00000000a002', 'probability', 3,
   'You roll a fair die repeatedly until you get a 6. What is the expected sum of all the rolls, including the 6?',
   '21. Expected number of rolls is 6; by Wald''s identity, with the conditioning on non-6 rolls averaging 3, E = 5 * 3 + 6 = 21.',
   '["Finds expected number of rolls", "Handles conditioning correctly", "Reaches 21"]', true),
  ('00000000-0000-0000-0000-00000000a003', 'stochastic-calculus', 3,
   'Use Itô''s lemma to find the dynamics of $\ln S_t$ when $S_t$ follows geometric Brownian motion $dS_t = \mu S_t\,dt + \sigma S_t\,dW_t$.',
   'd ln S = (mu - sigma^2 / 2) dt + sigma dW.',
   '["States Ito''s lemma", "Computes second-order term", "Correct drift adjustment"]', true),
  ('00000000-0000-0000-0000-00000000a004', 'derivatives', 2,
   'State put-call parity for European options on a non-dividend-paying stock and explain how to arbitrage a violation.',
   'C - P = S - K e^{-rT}. If C - P is too high, sell the call, buy the put and the stock, borrow K e^{-rT}.',
   '["Correct parity relation", "Builds the arbitrage portfolio", "Explains the riskless payoff"]', true),
  ('00000000-0000-0000-0000-00000000a005', 'brainteaser', 1,
   'How many trailing zeros does 100! have?',
   '24: floor(100/5) + floor(100/25).',
   '["Counts factors of 5", "Includes 25s", "Answers 24"]', true),
  ('00000000-0000-0000-0000-00000000a006', 'risk', 2,
   'What is Value at Risk, and what are its main weaknesses as a risk measure?',
   'Loss quantile at a confidence level over a horizon; not subadditive, says nothing about tail size beyond the quantile, model-dependent.',
   '["Correct definition", "Names subadditivity issue", "Mentions tail blindness or alternatives such as expected shortfall"]', true);

insert into public.track_questions (track_id, question_id, position)
select t.id, q.id, row_number() over (partition by t.id order by q.id)
from public.tracks t
join public.questions q on
  (t.slug = 'trading' and q.topic in ('probability', 'brainteaser', 'derivatives'))
  or (t.slug = 'quant-research' and q.topic in ('probability', 'stochastic-calculus'))
  or (t.slug = 'risk' and q.topic in ('risk', 'probability'))
  or (t.slug = 'structuring' and q.topic in ('derivatives', 'stochastic-calculus'));
