import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useMemo,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { AskUserQuestionItem, QuestionAnswer } from 'shared/types';
import { QuestionIcon } from '@phosphor-icons/react';

export interface AskUserQuestionBannerHandle {
  /** Submit a custom free-text answer for the current question (triggered by Enter in the editor) */
  submitCustomAnswer: (text: string) => void;
}

interface AskUserQuestionBannerProps {
  questions: AskUserQuestionItem[];
  onSubmitAnswers: (answers: QuestionAnswer[]) => void;
  isSubmitting: boolean;
  isTimedOut: boolean;
  error: string | null;
}

export const AskUserQuestionBanner = forwardRef<
  AskUserQuestionBannerHandle,
  AskUserQuestionBannerProps
>(function AskUserQuestionBanner(
  { questions, onSubmitAnswers, isSubmitting, isTimedOut, error },
  ref
) {
  const { t } = useTranslation('common');
  // Track completed answers: question text -> selected labels array
  const [answers, setAnswers] = useState<Record<string, string[]>>({});

  // Convert internal state to ordered QuestionAnswer[] for submission
  const toQuestionAnswers = useCallback(
    (rec: Record<string, string[]>): QuestionAnswer[] =>
      questions
        .filter((q) => rec[q.question] !== undefined)
        .map((q) => ({ question: q.question, answer: rec[q.question] })),
    [questions]
  );
  // Track which question index we're currently showing
  const currentIndex = useMemo(() => {
    for (let i = 0; i < questions.length; i++) {
      if (answers[questions[i].question] === undefined) return i;
    }
    return questions.length; // all answered
  }, [questions, answers]);

  // For multi-select: track toggled labels for the current question
  const [multiSelectLabels, setMultiSelectLabels] = useState<Set<string>>(
    new Set()
  );

  const currentQuestion =
    currentIndex < questions.length ? questions[currentIndex] : null;
  const isAllAnswered = currentIndex >= questions.length;
  const disabled = isSubmitting || isTimedOut;

  // Select an option for single-select questions → immediately advance
  const handleSelectOption = useCallback(
    (label: string) => {
      if (disabled || !currentQuestion) return;

      if (currentQuestion.multiSelect) {
        // Toggle label in multi-select set
        setMultiSelectLabels((prev) => {
          const next = new Set(prev);
          if (next.has(label)) {
            next.delete(label);
          } else {
            next.add(label);
          }
          return next;
        });
      } else {
        // Single select → record answer and advance
        const newAnswers = {
          ...answers,
          [currentQuestion.question]: [label],
        };
        setAnswers(newAnswers);

        // If this was the last question, submit
        if (currentIndex === questions.length - 1) {
          onSubmitAnswers(toQuestionAnswers(newAnswers));
        }
      }
    },
    [
      disabled,
      currentQuestion,
      answers,
      currentIndex,
      questions.length,
      onSubmitAnswers,
      toQuestionAnswers,
    ]
  );

  // Confirm multi-select or "Other" text answer
  const handleConfirmMultiSelect = useCallback(() => {
    if (disabled || !currentQuestion) return;

    const labels = Array.from(multiSelectLabels);
    if (labels.length === 0) return;

    const newAnswers = {
      ...answers,
      [currentQuestion.question]: labels,
    };
    setAnswers(newAnswers);
    setMultiSelectLabels(new Set());

    if (currentIndex === questions.length - 1) {
      onSubmitAnswers(toQuestionAnswers(newAnswers));
    }
  }, [
    disabled,
    currentQuestion,
    multiSelectLabels,
    answers,
    currentIndex,
    questions.length,
    onSubmitAnswers,
    toQuestionAnswers,
  ]);

  const [otherText, setOtherText] = useState('');

  const submitCustom = useCallback(
    (text: string) => {
      if (disabled || !currentQuestion || !text.trim()) return;
      const newAnswers = {
        ...answers,
        [currentQuestion.question]: [text.trim()],
      };
      setAnswers(newAnswers);
      setMultiSelectLabels(new Set());
      if (currentIndex === questions.length - 1) {
        onSubmitAnswers(toQuestionAnswers(newAnswers));
      }
    },
    [
      disabled,
      currentQuestion,
      answers,
      currentIndex,
      questions.length,
      onSubmitAnswers,
      toQuestionAnswers,
    ]
  );

  useImperativeHandle(
    ref,
    () => ({
      submitCustomAnswer: submitCustom,
    }),
    [submitCustom]
  );

  if (isAllAnswered && !isSubmitting) return null;

  return (
    <div className="border-b">
      {/* Header */}
      <div className="flex items-center gap-base px-double py-base">
        <QuestionIcon className="h-4 w-4 text-brand flex-shrink-0" />
        <span className="text-sm text-normal flex-1">
          {t('askQuestion.title')}
          {questions.length > 1 && (
            <span className="text-low ml-1">
              ({Math.min(currentIndex + 1, questions.length)}/{questions.length}
              )
            </span>
          )}
        </span>
      </div>

      {/* Current question */}
      {currentQuestion && (
        <div className="px-double pb-base">
          <div className="flex items-center gap-base mb-base">
            <span className="text-xs font-medium text-low bg-secondary px-1 py-0.5 rounded">
              {currentQuestion.header}
            </span>
            {currentQuestion.multiSelect && (
              <span className="text-xs text-low">
                {t('askQuestion.selectMultiple')}
              </span>
            )}
          </div>
          <p className="text-sm font-medium text-normal mb-base">
            {currentQuestion.question}
          </p>
          {/* cdesktop: options one per row with their description, then a row to type your own answer */}
          <div className="flex flex-col gap-1">
            {currentQuestion.options.map((opt, i) => {
              const isSelected =
                currentQuestion.multiSelect && multiSelectLabels.has(opt.label);
              return (
                <button
                  key={opt.label}
                  type="button"
                  disabled={disabled}
                  onClick={() => handleSelectOption(opt.label)}
                  className={`
                    group flex w-full items-start gap-2 rounded-md border px-2.5 py-1.5 text-left text-sm transition-all
                    ${
                      isSelected
                        ? 'border-brand bg-brand/10 text-normal'
                        : 'border-border text-normal hover:border-brand/40 hover:bg-accent'
                    }
                    ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}
                  `}
                >
                  <span className="w-4 flex-shrink-0 text-low">{i + 1}.</span>
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">{opt.label}</span>
                    {opt.description && (
                      <span className="text-xs text-low">{opt.description}</span>
                    )}
                  </span>
                </button>
              );
            })}
            <form
              className="flex w-full items-center gap-2 rounded-md border border-border px-2.5 py-1 focus-within:border-brand/60"
              onSubmit={(e) => {
                e.preventDefault();
                submitCustom(otherText);
                setOtherText('');
              }}
            >
              <span className="w-4 flex-shrink-0 text-sm text-low">
                {currentQuestion.options.length + 1}.
              </span>
              <input
                type="text"
                value={otherText}
                disabled={disabled}
                onChange={(e) => setOtherText(e.target.value)}
                placeholder={t('askQuestion.otherPlaceholder', 'Other: type your own answer')}
                className="min-w-0 flex-1 bg-transparent py-0.5 text-sm text-normal outline-none placeholder:text-low"
              />
              {otherText.trim() && (
                <button
                  type="submit"
                  disabled={disabled}
                  className="rounded-md bg-brand px-2.5 py-0.5 text-xs font-medium text-white hover:bg-brand/90 disabled:opacity-50"
                >
                  {t('askQuestion.otherSend', 'Send')}
                </button>
              )}
            </form>
          </div>
          {/* Multi-select confirm button */}
          {currentQuestion.multiSelect && multiSelectLabels.size > 0 && (
            <button
              type="button"
              disabled={disabled}
              onClick={handleConfirmMultiSelect}
              className="mt-2 rounded-md bg-brand px-3 py-1 text-xs font-medium text-white hover:bg-brand/90 transition-colors disabled:opacity-50"
            >
              {t('askQuestion.confirmSelection')}
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="px-double pb-base text-sm text-error">{error}</div>
      )}

      {isSubmitting && (
        <div className="px-double pb-base text-sm text-low">
          {t('askQuestion.submitting')}
        </div>
      )}
    </div>
  );
});
