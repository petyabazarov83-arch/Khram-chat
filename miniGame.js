const QUESTIONS = [
  { question: 'Какая планета известна как Красная планета?', options: ['Венера', 'Марс', 'Юпитер', 'Меркурий'], answer: 1 },
  { question: 'Сколько сторон у шестиугольника?', options: ['Пять', 'Шесть', 'Семь', 'Восемь'], answer: 1 },
  { question: 'Какой океан самый большой?', options: ['Атлантический', 'Индийский', 'Тихий', 'Северный Ледовитый'], answer: 2 },
  { question: 'Как называется столица Японии?', options: ['Киото', 'Осака', 'Токио', 'Нагоя'], answer: 2 },
  { question: 'Какой газ растения поглощают при фотосинтезе?', options: ['Кислород', 'Углекислый газ', 'Азот', 'Водород'], answer: 1 },
  { question: 'Сколько минут в двух часах?', options: ['90', '100', '120', '180'], answer: 2 },
  { question: 'Какое животное является самым крупным на Земле?', options: ['Африканский слон', 'Синий кит', 'Жираф', 'Кашалот'], answer: 1 },
  { question: 'Какой инструмент измеряет температуру?', options: ['Барометр', 'Термометр', 'Компас', 'Гигрометр'], answer: 1 }
];

function normalizeAnswer(input, optionCount = 4) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Выбери один из предложенных вариантов.');
  const answerIndex = Number(input && input.answerIndex);
  if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex >= optionCount) {
    throw new TypeError('Выбери один из предложенных вариантов.');
  }
  return answerIndex;
}

module.exports = { QUESTIONS, normalizeAnswer };
