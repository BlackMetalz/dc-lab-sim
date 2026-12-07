import { ExternalLink, GraduationCap } from "lucide-react";
import commandFamiliesData from "@/data/commandFamilies.json";
import { useLearningProgressStore } from "@/store/learningProgressStore";
import { ExamReadinessHero } from "./exam-dashboard/ExamReadinessHero";
import { ToolQuizCard } from "./exam-dashboard/ToolQuizCard";
import { RecentExamHistory } from "./exam-dashboard/RecentExamHistory";
import { ExamGuideReference } from "./ExamGuideReference";

/** NVIDIA's own page for the NCP-AII exam, anchored at the exam details. */
const NVIDIA_EXAM_URL =
  "https://www.nvidia.com/en-us/learn/certification/ai-infrastructure-professional/#exam";

interface CommandFamily {
  id: string;
  name: string;
  icon: string;
  description: string;
  quickRule: string;
  tools: { name: string }[];
}

export interface ExamsViewProps {
  onOpenToolQuiz: (familyId: string) => void;
  onOpenMasteryQuiz: (familyId: string) => void;
}

export function ExamsView({
  onOpenToolQuiz,
  onOpenMasteryQuiz,
}: ExamsViewProps) {
  const familyQuizScores = useLearningProgressStore((s) => s.familyQuizScores);
  const masteryQuizScores = useLearningProgressStore(
    (s) => s.masteryQuizScores,
  );

  const families = (commandFamiliesData as { families: CommandFamily[] })
    .families;

  return (
    <div data-testid="exams-list" className="p-6 h-full overflow-auto">
      <div className="max-w-6xl mx-auto space-y-8">
        {/* Readiness Hero */}
        <div data-tour="exam-readiness">
          <ExamReadinessHero />
        </div>

        {/* The real exam lives at NVIDIA; we do not simulate it. */}
        <section data-tour="exam-registration">
          <h2 className="text-lg font-bold text-white mb-1">The Real Exam</h2>
          <p className="text-sm text-gray-400 mb-4">
            Question count, duration, price and registration are set by NVIDIA.
            Go to the source rather than a copy of it.
          </p>
          <a
            href={NVIDIA_EXAM_URL}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="nvidia-exam-link"
            className="flex items-start gap-3 p-4 bg-gray-900 rounded-lg border border-gray-700 hover:border-nvidia-green/50 hover:bg-gray-800 transition-colors group"
          >
            <div className="text-nvidia-green mt-0.5">
              <GraduationCap className="w-5 h-5" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-medium text-white text-sm group-hover:text-nvidia-green transition-colors">
                  NVIDIA Certified Professional &mdash; AI Infrastructure
                </span>
                <ExternalLink className="w-3 h-3 text-gray-500 group-hover:text-nvidia-green" />
              </div>
              <p className="text-xs text-gray-400 mt-0.5">
                Official exam page: objectives, format and the practice
                questions NVIDIA publishes.
              </p>
            </div>
          </a>
        </section>

        {/* Tool Mastery Quizzes */}
        <section data-tour="tool-mastery">
          <h2 className="text-lg font-bold text-white mb-1">
            Tool Mastery Quizzes
          </h2>
          <p className="text-sm text-gray-400 mb-4">
            Test your knowledge of specific command families — from tool
            selection to deep mastery of flags, output, and troubleshooting.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {families.map((family) => (
              <ToolQuizCard
                key={family.id}
                familyId={family.id}
                familyName={family.name}
                familyIcon={family.icon}
                tools={family.tools.map((t) => t.name)}
                description={family.description}
                quizResult={familyQuizScores[family.id]}
                masteryResult={masteryQuizScores[family.id]}
                onTakeQuiz={onOpenToolQuiz}
                onTakeMasteryQuiz={onOpenMasteryQuiz}
              />
            ))}
          </div>
        </section>

        {/* Quiz history */}
        <div data-tour="exam-history">
          <RecentExamHistory />
        </div>

        {/* Exam blueprint, domain by domain */}
        <section data-tour="exam-guide">
          <ExamGuideReference />
        </section>
      </div>
    </div>
  );
}
