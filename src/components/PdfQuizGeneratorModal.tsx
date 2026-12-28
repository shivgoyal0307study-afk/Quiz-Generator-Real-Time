import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCopy,
  ExternalLink,
  Loader2,
  Trash2,
  X,
} from 'lucide-react';
import { formatUserError } from '@/src/lib/firebase';
import { clamp, getQuestionTypeLabel, LIMITS } from '@/src/lib/quizUtils';
import type { QuestionDraft, QuestionType } from '@/src/types';

type Difficulty = 'easy' | 'medium' | 'hard';

interface DraftWithMeta extends QuestionDraft {
  keep: boolean;
  topic?: string;
}

interface PdfQuizGeneratorModalProps {
  mode: 'create-room' | 'append-room';
  defaultTimerSec: number;
  existingQuestionCount?: number;
  onClose: () => void;
  onConfirm: (payload: {
    roomTitle: string;
    defaultTimerSec: number;
    questions: QuestionDraft[];
  }) => Promise<void>;
}

function buildOwnGeminiPrompt(params: {
  questionCount: number;
  difficulty: Difficulty;
  types: QuestionType[];
  focusTopics: string;
}): string {
  const typeSpecs = params.types.map((t) => {
    if (t === 'true_false') {
      return '"true_false" (options must be ["True", "False"], exactly 1 correct index: 0 or 1)';
    }
    if (t === 'mcq') {
      return '"mcq" (4 concise options, exactly 1 correct index)';
    }
    return '"multiple" (4 to 5 concise options, at least 2 correct indices)';
  });

  return [
    `Read the attached course PDF and create exactly ${params.questionCount} quiz questions strictly from its content.`,
    `Difficulty: ${params.difficulty}.`,
    params.focusTopics.trim()
      ? `Prioritize these chapters or topics: ${params.focusTopics.trim()}.`
      : 'Cover the main sections evenly.',
    `Allowed types (mix them): ${typeSpecs.join('; ')}.`,
    'Rules:',
    '- Keep prompts concise (under 220 chars) and options concise (under 90 chars).',
    '- Return ONLY valid JSON (no commentary) matching this exact shape:',
    JSON.stringify(
      {
        suggestedTitle: 'Short 2-6 word quiz title',
        questions: [
          {
            type: 'mcq',
            topic: 'Topic',
            prompt: 'Question text here?',
            options: ['Option A', 'Option B', 'Option C', 'Option D'],
            correctIndices: [0],
          },
        ],
      },
      null,
      2,
    ),
  ].join('\n');
}

function parsePastedJson(
  rawInput: string,
  defaultTimerSec: number,
  maxCapacity: number,
): {
  suggestedTitle: string;
  questions: DraftWithMeta[];
} {
  let cleaned = rawInput.trim();
  if (!cleaned) {
    throw new Error('Paste Gemini JSON first.');
  }

  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  let parsed: Record<string, unknown>;
  try {
    const val: unknown = JSON.parse(cleaned);
    if (Array.isArray(val)) {
      parsed = { questions: val };
    } else if (val && typeof val === 'object') {
      parsed = val as Record<string, unknown>;
    } else {
      throw new Error('Invalid JSON.');
    }
  } catch {
    throw new Error('Invalid JSON. Paste only the JSON block from Gemini.');
  }

  const rawQuestions = Array.isArray(parsed.questions) ? parsed.questions : [];
  const sanitized: DraftWithMeta[] = [];

  for (const item of rawQuestions) {
    if (sanitized.length >= Math.min(maxCapacity, LIMITS.QUESTIONS_MAX)) break;
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;

    const rawType = typeof obj.type === 'string' ? obj.type : 'mcq';
    const type: QuestionType =
      rawType === 'true_false' || rawType === 'mcq' || rawType === 'multiple' ? rawType : 'mcq';
    const prompt = typeof obj.prompt === 'string' ? obj.prompt.trim().slice(0, LIMITS.PROMPT_MAX) : '';
    if (!prompt) continue;

    const topic = typeof obj.topic === 'string' ? obj.topic.trim().slice(0, 60) : undefined;
    const rawIndices = Array.isArray(obj.correctIndices)
      ? obj.correctIndices.filter((n): n is number => typeof n === 'number' && Number.isInteger(n))
      : [];

    if (type === 'true_false') {
      const idx = rawIndices.find((i) => i === 0 || i === 1);
      if (idx === undefined) continue;
      sanitized.push({
        type: 'true_false',
        prompt,
        options: ['True', 'False'],
        correctIndices: [idx],
        timeLimitSec: defaultTimerSec,
        topic,
        keep: true,
      });
      continue;
    }

    const options = Array.isArray(obj.options)
      ? obj.options
          .filter((o): o is string => typeof o === 'string')
          .map((o) => o.trim().slice(0, LIMITS.OPTION_MAX))
          .filter((o) => o.length > 0)
          .slice(0, LIMITS.OPTIONS_MAX)
      : [];

    if (options.length < LIMITS.OPTIONS_MIN) continue;

    const validCorrect = Array.from(
      new Set(rawIndices.filter((i) => i >= 0 && i < options.length)),
    ).sort((a, b) => a - b);

    if (type === 'mcq' && validCorrect.length >= 1) {
      sanitized.push({
        type: 'mcq',
        prompt,
        options,
        correctIndices: [validCorrect[0]],
        timeLimitSec: defaultTimerSec,
        topic,
        keep: true,
      });
    } else if (type === 'multiple' && validCorrect.length >= 2) {
      sanitized.push({
        type: 'multiple',
        prompt,
        options,
        correctIndices: validCorrect,
        timeLimitSec: defaultTimerSec,
        topic,
        keep: true,
      });
    } else if (type === 'multiple' && validCorrect.length === 1) {
      sanitized.push({
        type: 'mcq',
        prompt,
        options,
        correctIndices: [validCorrect[0]],
        timeLimitSec: defaultTimerSec,
        topic,
        keep: true,
      });
    }
  }

  if (sanitized.length === 0) {
    throw new Error('No valid questions found in JSON.');
  }

  const suggestedTitle =
    typeof parsed.suggestedTitle === 'string' && parsed.suggestedTitle.trim()
      ? parsed.suggestedTitle.trim().slice(0, LIMITS.ROOM_TITLE_MAX)
      : 'Quiz';

  return { suggestedTitle, questions: sanitized };
}

export function PdfQuizGeneratorModal({
  mode,
  defaultTimerSec,
  existingQuestionCount = 0,
  onClose,
  onConfirm,
}: PdfQuizGeneratorModalProps) {
  const [questionCount, setQuestionCount] = useState<number>(8);
  const [difficulty, setDifficulty] = useState<Difficulty>('medium');
  const [selectedTypes, setSelectedTypes] = useState<QuestionType[]>([
    'mcq',
    'true_false',
    'multiple',
  ]);
  const [timerSec, setTimerSec] = useState<number>(defaultTimerSec || LIMITS.TIMER_DEFAULT);
  const [focusTopics, setFocusTopics] = useState<string>('');
  const [roomTitle, setRoomTitle] = useState<string>('');

  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [pastedJson, setPastedJson] = useState('');

  const [step, setStep] = useState<'configure' | 'review'>('configure');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generatedQuestions, setGeneratedQuestions] = useState<DraftWithMeta[]>([]);

  const remainingCapacity = Math.max(0, LIMITS.QUESTIONS_MAX - existingQuestionCount);

  const toggleType = (t: QuestionType) => {
    setError(null);
    setSelectedTypes((prev) => {
      if (prev.includes(t)) {
        if (prev.length === 1) return prev;
        return prev.filter((item) => item !== t);
      }
      return [...prev, t];
    });
  };

  const handleCopyPrompt = async () => {
    const promptText = buildOwnGeminiPrompt({
      questionCount: clamp(
        Math.round(questionCount),
        1,
        Math.min(20, Math.max(1, remainingCapacity)),
      ),
      difficulty,
      types: selectedTypes,
      focusTopics,
    });
    try {
      await navigator.clipboard.writeText(promptText);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 2000);
    } catch {
      setError('Clipboard access was blocked.');
    }
  };

  const handleParsePasted = async (autoCreateAfter: boolean) => {
    setError(null);
    if (remainingCapacity <= 0) {
      setError(`Maximum of ${LIMITS.QUESTIONS_MAX} questions reached.`);
      return;
    }
    const clampedTimer = clamp(Math.round(timerSec), LIMITS.TIMER_MIN, LIMITS.TIMER_MAX);
    try {
      const parsed = parsePastedJson(pastedJson, clampedTimer, remainingCapacity);
      if (autoCreateAfter) {
        setSaving(true);
        await onConfirm({
          roomTitle: (roomTitle.trim() || parsed.suggestedTitle).slice(0, LIMITS.ROOM_TITLE_MAX),
          defaultTimerSec: clampedTimer,
          questions: parsed.questions.map((q) => ({
            type: q.type,
            prompt: q.prompt,
            options: q.options,
            correctIndices: q.correctIndices,
            timeLimitSec: clampedTimer,
          })),
        });
        return;
      }

      if (!roomTitle.trim()) {
        setRoomTitle(parsed.suggestedTitle);
      }
      setGeneratedQuestions(parsed.questions);
      setStep('review');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid JSON.');
      setSaving(false);
    }
  };

  const keptQuestions = generatedQuestions.filter((q) => q.keep);

  const handleConfirm = async () => {
    setError(null);
    if (keptQuestions.length === 0) {
      setError('Select at least one question.');
      return;
    }
    if (keptQuestions.some((q) => !q.prompt.trim())) {
      setError('Every question needs a prompt.');
      return;
    }

    setSaving(true);
    try {
      await onConfirm({
        roomTitle: (roomTitle.trim() || 'Quiz').slice(0, LIMITS.ROOM_TITLE_MAX),
        defaultTimerSec: clamp(Math.round(timerSec), LIMITS.TIMER_MIN, LIMITS.TIMER_MAX),
        questions: keptQuestions.map((q) => ({
          type: q.type,
          prompt: q.prompt.trim().slice(0, LIMITS.PROMPT_MAX),
          options: q.options.map((o) => o.trim().slice(0, LIMITS.OPTION_MAX)),
          correctIndices: q.correctIndices,
          timeLimitSec: clamp(Math.round(q.timeLimitSec), LIMITS.TIMER_MIN, LIMITS.TIMER_MAX),
        })),
      });
    } catch (err) {
      setError(formatUserError(err, 'Unable to save questions.'));
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0F172A]/40 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pdf-modal-title"
    >
      <div className="w-full max-w-2xl border border-[#E2E8F0] bg-white rounded-2xl overflow-hidden my-auto shadow-xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-center justify-between gap-4">
          <h2 id="pdf-modal-title" className="text-base font-semibold text-[#0F172A] truncate">
            {step === 'configure'
              ? 'Use Your Own Gemini'
              : `${keptQuestions.length} of ${generatedQuestions.length} selected`}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        {step === 'configure' ? (
          <div className="p-6 space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label
                  htmlFor="pdf-q-count"
                  className="block text-xs font-medium text-[#475569] mb-1.5"
                >
                  Questions
                </label>
                <input
                  id="pdf-q-count"
                  type="number"
                  min={1}
                  max={Math.max(1, Math.min(20, remainingCapacity))}
                  value={questionCount}
                  onChange={(e) => setQuestionCount(Number(e.target.value))}
                  className="w-full h-10 px-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] font-mono tabular-nums text-sm text-[#0F172A] focus:outline-none focus:border-[#4F46E5] focus:bg-white"
                />
              </div>

              <div>
                <label
                  htmlFor="pdf-timer"
                  className="block text-xs font-medium text-[#475569] mb-1.5"
                >
                  Timer (s)
                </label>
                <input
                  id="pdf-timer"
                  type="number"
                  min={LIMITS.TIMER_MIN}
                  max={LIMITS.TIMER_MAX}
                  value={timerSec}
                  onChange={(e) => setTimerSec(Number(e.target.value))}
                  className="w-full h-10 px-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] font-mono tabular-nums text-sm text-[#0F172A] focus:outline-none focus:border-[#4F46E5] focus:bg-white"
                />
              </div>

              <div>
                <span className="block text-xs font-medium text-[#475569] mb-1.5">Difficulty</span>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-lg border border-[#E2E8F0] bg-[#F1F5F9] h-10">
                  {(['easy', 'medium', 'hard'] as Difficulty[]).map((level) => (
                    <button
                      key={level}
                      type="button"
                      onClick={() => setDifficulty(level)}
                      className={`text-xs font-medium rounded-md capitalize transition-colors cursor-pointer ${
                        difficulty === level
                          ? 'bg-white text-[#0F172A] shadow-xs'
                          : 'text-[#64748B] hover:text-[#0F172A]'
                      }`}
                    >
                      {level}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end">
              <div className="sm:col-span-5">
                <label
                  htmlFor="pdf-focus"
                  className="block text-xs font-medium text-[#475569] mb-1.5"
                >
                  Topics (optional)
                </label>
                <input
                  id="pdf-focus"
                  type="text"
                  maxLength={200}
                  value={focusTopics}
                  onChange={(e) => setFocusTopics(e.target.value)}
                  placeholder="Chapter 1, Chapter 2"
                  className="w-full h-10 px-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] text-sm text-[#0F172A] placeholder-[#64748B] focus:outline-none focus:border-[#4F46E5] focus:bg-white"
                />
              </div>
              <div className="sm:col-span-7 flex flex-wrap gap-1.5">
                {(['mcq', 'true_false', 'multiple'] as QuestionType[]).map((t) => {
                  const active = selectedTypes.includes(t);
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => toggleType(t)}
                      className={`inline-flex items-center gap-1 px-2.5 h-10 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? 'border-[#4F46E5] bg-[#EEF2FF] text-[#4F46E5]'
                          : 'border-[#CBD5E1] bg-white text-[#64748B] hover:text-[#0F172A]'
                      }`}
                    >
                      {active && <Check className="w-3 h-3" />}
                      {getQuestionTypeLabel(t)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => void handleCopyPrompt()}
                className="inline-flex items-center gap-1.5 h-10 px-4 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
              >
                {copiedPrompt ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    Copied
                  </>
                ) : (
                  <>
                    <ClipboardCopy className="w-3.5 h-3.5" />
                    Copy Prompt
                  </>
                )}
              </button>
              <a
                href="https://gemini.google.com/app"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 h-10 px-4 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#0F172A] whitespace-nowrap"
              >
                Open Gemini
                <ExternalLink className="w-3.5 h-3.5 text-[#64748B]" />
              </a>
            </div>

            <div>
              <label
                htmlFor="pasted-gemini-json"
                className="block text-xs font-medium text-[#475569] mb-1.5"
              >
                Paste JSON Response
              </label>
              <textarea
                id="pasted-gemini-json"
                rows={7}
                value={pastedJson}
                onChange={(e) => setPastedJson(e.target.value)}
                placeholder='{"suggestedTitle": "...", "questions": [ ... ]}'
                className="w-full px-3.5 py-2.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] font-mono text-xs text-[#0F172A] placeholder-[#64748B] focus:outline-none focus:border-[#4F46E5] focus:bg-white"
              />
            </div>

            {error && (
              <div className="border border-red-200 bg-red-50 rounded-lg px-3.5 py-2.5 text-xs text-red-700 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-[#E2E8F0]">
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="h-10 px-4 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#334155] cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || !pastedJson.trim()}
                onClick={() => void handleParsePasted(false)}
                className="h-10 px-4 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] disabled:opacity-50 text-xs font-medium text-[#0F172A] cursor-pointer whitespace-nowrap"
              >
                Review
              </button>
              <button
                type="button"
                disabled={saving || !pastedJson.trim()}
                onClick={() => void handleParsePasted(true)}
                className="inline-flex items-center gap-2 h-10 px-5 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] disabled:opacity-50 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
              >
                {saving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Saving...
                  </>
                ) : mode === 'create-room' ? (
                  'Create Quiz'
                ) : (
                  'Add Questions'
                )}
              </button>
            </div>
          </div>
        ) : (
          <div className="p-6 space-y-5">
            {mode === 'create-room' && (
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end">
                <div className="sm:col-span-9">
                  <label
                    htmlFor="pdf-room-title"
                    className="block text-xs font-medium text-[#475569] mb-1.5"
                  >
                    Quiz Title
                  </label>
                  <input
                    id="pdf-room-title"
                    type="text"
                    value={roomTitle}
                    onChange={(e) => setRoomTitle(e.target.value)}
                    maxLength={LIMITS.ROOM_TITLE_MAX}
                    placeholder="Quiz Title"
                    className="w-full h-10 px-3.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] text-sm text-[#0F172A] focus:outline-none focus:border-[#4F46E5] focus:bg-white"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label
                    htmlFor="pdf-review-timer"
                    className="block text-xs font-medium text-[#475569] mb-1.5"
                  >
                    Timer (s)
                  </label>
                  <input
                    id="pdf-review-timer"
                    type="number"
                    min={LIMITS.TIMER_MIN}
                    max={LIMITS.TIMER_MAX}
                    value={timerSec}
                    onChange={(e) => setTimerSec(Number(e.target.value))}
                    className="w-full h-10 px-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] font-mono tabular-nums text-sm text-[#0F172A] focus:outline-none focus:border-[#4F46E5] focus:bg-white"
                  />
                </div>
              </div>
            )}

            <div className="max-h-[45vh] overflow-y-auto space-y-3 pr-1">
              {generatedQuestions.map((q, idx) => (
                <div
                  key={idx}
                  className={`rounded-xl border p-4 space-y-2.5 transition-colors ${
                    q.keep
                      ? 'border-[#E2E8F0] bg-[#F8FAFC]'
                      : 'border-[#E2E8F0] bg-white opacity-50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#64748B]">
                      <span className="font-mono tabular-nums text-[#334155]">Q{idx + 1}</span>
                      <span aria-hidden="true">·</span>
                      <span>{getQuestionTypeLabel(q.type)}</span>
                      {q.topic && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#334155]">{q.topic}</span>
                        </>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setGeneratedQuestions((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, keep: !item.keep } : item)),
                          )
                        }
                        className={`text-xs font-medium cursor-pointer ${
                          q.keep ? 'text-emerald-700' : 'text-[#475569] hover:text-[#0F172A]'
                        }`}
                      >
                        {q.keep ? 'Keep' : 'Restore'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setGeneratedQuestions((prev) => prev.filter((_, i) => i !== idx))
                        }
                        aria-label={`Remove question ${idx + 1}`}
                        className="p-1 text-[#64748B] hover:text-red-700 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <input
                    type="text"
                    aria-label={`Question ${idx + 1} prompt`}
                    value={q.prompt}
                    maxLength={LIMITS.PROMPT_MAX}
                    onChange={(e) =>
                      setGeneratedQuestions((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, prompt: e.target.value } : item)),
                      )
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[#CBD5E1] bg-white text-sm font-medium text-[#0F172A] focus:outline-none focus:border-[#4F46E5]"
                  />

                  <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
                    {q.options.map((opt, oIdx) => {
                      const isRight = q.correctIndices.includes(oIdx);
                      return (
                        <span
                          key={oIdx}
                          className={`inline-flex items-center gap-1 ${
                            isRight ? 'text-emerald-700 font-medium' : 'text-[#64748B]'
                          }`}
                        >
                          {isRight && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                          {String.fromCharCode(65 + oIdx)}. {opt}
                        </span>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            {error && (
              <div className="border border-red-200 bg-red-50 rounded-lg px-3.5 py-2.5 text-xs text-red-700 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => {
                  setStep('configure');
                  setError(null);
                }}
                disabled={saving}
                className="h-10 px-4 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs font-medium text-[#334155] cursor-pointer disabled:opacity-50"
              >
                Back
              </button>
              <button
                type="button"
                disabled={saving || keptQuestions.length === 0}
                onClick={() => void handleConfirm()}
                className="inline-flex items-center gap-2 h-10 px-5 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] disabled:opacity-50 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
              >
                {saving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Saving...
                  </>
                ) : mode === 'create-room' ? (
                  `Create (${keptQuestions.length})`
                ) : (
                  `Add (${keptQuestions.length})`
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
