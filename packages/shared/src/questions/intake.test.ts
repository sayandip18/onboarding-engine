import { describe, expect, it } from 'vitest';
import { DEFAULT_QUESTION_SET as SET } from './default-set.js';
import { answerQuestion } from './engine.js';
import { interpretAnswer, ruleBasedInterpreter, type AnswerInterpreter } from './interpret.js';
import { intakeView } from './view.js';

const tags = (answer: string) => interpretAnswer(ruleBasedInterpreter, { question: 'Anything else?', answer });

describe('interpretAnswer', () => {
  it.each([
    ['I am struggling with maths', ['needs_more_support']],
    ['School is too easy, I get bored', ['wants_faster_pace']],
    ['I have coaching till 7 and need extra help', ['needs_more_support', 'schedule_constraints']],
    ['I do not need extra help', []],
    ["I'm not busy. I am weak in physics", ['needs_more_support']],
    ['Nothing really', []],
  ])('%s', async (text, expected) => {
    expect(await tags(text)).toEqual(expected);
  });

  it('drops low confidence, tags outside the enum, and survives a failing interpreter', async () => {
    const fake = (guess: AnswerInterpreter['guess']) => interpretAnswer({ guess }, { question: 'q', answer: 'a' });
    expect(await fake(async () => [
      { tag: 'needs_more_support', confidence: 0.69 },
      { tag: 'preparing_exam', confidence: 1 }, // must never be able to unlock exam content
      { tag: 'wants_faster_pace', confidence: 0.7 },
    ])).toEqual(['wants_faster_pace']);
    expect(await fake(() => Promise.reject(new Error('model down')))).toEqual([]);
  });
});

describe('intakeView', () => {
  it('exposes no tags, rules or inapplicable questions', () => {
    const a = answerQuestion(SET, [], 'goal', 'skills').answers;
    const view = intakeView(SET, a);
    expect(view.question).toEqual({
      id: 'skill_area', text: 'Which area interests you most?', type: 'single',
      options: [{ id: 'coding', label: 'Coding' }, { id: 'design', label: 'Design' }, { id: 'writing', label: 'Writing and communication' }],
    });
    expect(view.answered.map((x) => [x.question.id, x.value])).toEqual([['goal', 'skills']]);
    expect(view.content.map((c) => c.id)).toEqual(['welcome', 'skills_intro']);
    expect(JSON.stringify(view)).not.toMatch(/assertTags|requires|excludes|exam_which|exam_plan/);
  });
});
