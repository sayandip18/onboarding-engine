import type { QuestionSet } from './types.js';

/**
 * Seed question set (v1). Exam questions and the exam plan block carry both `requires: preparing_exam`
 * and `excludes: not_preparing_exam`, so a student who says they are not preparing can never see them.
 */
export const DEFAULT_QUESTION_SET: QuestionSet = {
  nodes: [
    {
      id: 'goal',
      text: 'What brings you to Alcovia?',
      type: 'single',
      priority: 100,
      options: [
        { id: 'exam', label: 'Preparing for a competitive exam', assertTags: ['preparing_exam'] },
        { id: 'skills', label: 'Building skills beyond school', assertTags: ['not_preparing_exam'] },
        { id: 'explore', label: 'Just exploring', assertTags: ['not_preparing_exam'] },
      ],
      branches: [
        { when: { optionIds: ['exam'] }, goto: 'exam_which' },
        { when: { optionIds: ['skills'] }, goto: 'skill_area' },
      ],
      defaultNext: 'study_slots',
    },
    {
      id: 'exam_which',
      text: 'Which exam are you preparing for?',
      type: 'single',
      priority: 90,
      requires: ['preparing_exam'],
      excludes: ['not_preparing_exam'],
      options: [
        { id: 'jee', label: 'JEE', assertTags: ['exam_jee'] },
        { id: 'neet', label: 'NEET', assertTags: ['exam_neet'] },
        { id: 'other_exam', label: 'Something else', assertTags: ['exam_other'] },
      ],
      defaultNext: 'exam_hours',
    },
    {
      id: 'exam_hours',
      text: 'How many hours a day can you give to exam prep?',
      type: 'single',
      priority: 80,
      requires: ['preparing_exam'],
      excludes: ['not_preparing_exam'],
      options: [
        { id: 'hours_lt2', label: 'Under 2 hours', assertTags: ['prep_light'] },
        { id: 'hours_2_4', label: '2 to 4 hours', assertTags: ['prep_regular'] },
        { id: 'hours_4p', label: 'More than 4 hours', assertTags: ['prep_intense'] },
      ],
      defaultNext: 'study_slots',
    },
    {
      id: 'skill_area',
      text: 'Which area interests you most?',
      type: 'single',
      priority: 90,
      requires: ['not_preparing_exam'],
      options: [
        { id: 'coding', label: 'Coding', assertTags: ['interest_coding'] },
        { id: 'design', label: 'Design', assertTags: ['interest_design'] },
        { id: 'writing', label: 'Writing and communication', assertTags: ['interest_writing'] },
      ],
      defaultNext: 'study_slots',
    },
    {
      id: 'study_slots',
      text: 'When do you usually study?',
      type: 'multi',
      priority: 50,
      options: [
        { id: 'morning', label: 'Mornings', assertTags: ['slot_morning'] },
        { id: 'afternoon', label: 'Afternoons', assertTags: ['slot_afternoon'] },
        { id: 'evening', label: 'Evenings', assertTags: ['slot_evening'] },
      ],
      defaultNext: 'anything_else',
    },
    {
      id: 'anything_else',
      text: 'Anything else we should know?',
      type: 'text',
      priority: 10,
    },
  ],
  contentBlocks: [
    { id: 'welcome', title: 'Welcome to Alcovia', body: 'Here is how your first week works.' },
    {
      id: 'exam_plan',
      title: 'Your exam prep plan',
      body: 'We will build a weekly plan around your exam and the hours you can give.',
      requires: ['preparing_exam'],
      excludes: ['not_preparing_exam'],
    },
    {
      id: 'skills_intro',
      title: 'Skill tracks for you',
      body: 'Pick a track and start your first project this week.',
      requires: ['not_preparing_exam'],
    },
  ],
};

/** Closed enum: the only tags a free-text answer can ever assert (see interpretAnswer). */
export const KNOWN_TEXT_TAGS = ['needs_more_support', 'wants_faster_pace', 'schedule_constraints'] as const;
