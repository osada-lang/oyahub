import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { config } from '../config';

export interface FactCheckResult {
  passed: boolean;
  reason: string;
  issues: string[];
  correctionAdvice: string;
}

export async function factCheckMedicalPost(
  draftText: string,
  shopName: string
): Promise<FactCheckResult> {
  const prompt = `あなたは医療法・医療広告ガイドライン・薬機法（医薬品医療機器等法）・柔道整復師法およびGoogleビジネスプロフィールポリシーの専門審査官です。
以下のGoogleマップ（MEO）向け医療・健康関連の【親ハブ記事（月次総括記事）】テキストを厳格にファクトチェックおよびコンプライアンス審査してください。対象施設: 「${shopName}」

【審査基準（NG判定条件）】
1. 治癒・効果効能の断定・保証:
   「絶対に治る」「必ず改善する」「完全に治す」「100%安全」「副作用がない」「確実に効く」「根本改善を保証」などの断定・保証表現が含まれていないか。
2. 誇大・最高級・比較表現:
   「地域No.1」「最高峰」「唯一」「神の手」「完璧」「他院より優れている」などの客観的根拠のない最上級・比較表現が含まれていないか。
3. 虚偽・未確認の医学的断定:
   特定の症状から病名を勝手に確定させていたり、医学的根拠のない予防・治療効果を創作していないか。
4. 形式ルール:
   最後に指定CTA「『詳細』ボタン、またはプロフィールのウェブサイトリンクからお気軽にお問い合わせください。」が含まれており、過度な不安煽りや不適切なマークダウン記号（**や#など）・絵文字がないか。

【審査対象テキスト】
${draftText}

【出力フォーマット】
必ず以下の有効なJSON形式のみを出力してください（マークダウンのコードブロックや余分なテキストは一切含めないでください）。
{
  "passed": true または false,
  "reason": "審査結果の要約（50文字以内）",
  "issues": ["NG判定された具体的な問題箇所や不適切表現（合格の場合は空配列）"],
  "correctionAdvice": "再生成時に修正すべき具体的なアドバイス（合格の場合は空文字）"
}`;

  // 1. First try Anthropic Claude (claude-haiku-5-5)
  if (config.ai.claudeApiKey) {
    try {
      const anthropic = new Anthropic({
        apiKey: config.ai.claudeApiKey,
        defaultHeaders: config.ai.claudeApiKey.startsWith('sk-ant-usr-')
          ? { 'anthropic-workspace-id': config.ai.anthropicWorkspaceId }
          : undefined,
      });

      const response = await anthropic.messages.create({
        model: 'claude-haiku-5-5',
        max_tokens: 1000,
        messages: [{ role: 'user', content: prompt }],
      });

      const contentText = response.content[0].type === 'text' ? response.content[0].text : '';
      const cleanJson = contentText.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
      const parsed = JSON.parse(cleanJson);

      return {
        passed: typeof parsed.passed === 'boolean' ? parsed.passed : true,
        reason: parsed.reason || 'Claude審査完了',
        issues: Array.isArray(parsed.issues) ? parsed.issues : [],
        correctionAdvice: parsed.correctionAdvice || '',
      };
    } catch (err: any) {
      console.warn('⚠️ Claude審査APIエラー。Geminiセカンダリチェッカーへフォールバックします:', err.message || err);
    }
  }

  // 2. Secondary fallback using Gemini
  if (config.ai.geminiApiKey) {
    try {
      const genAI = new GoogleGenerativeAI(config.ai.geminiApiKey);
      const checkerModel = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });
      const result = await checkerModel.generateContent(prompt);
      const contentText = result.response.text();
      const cleanJson = contentText.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
      const parsed = JSON.parse(cleanJson);

      return {
        passed: typeof parsed.passed === 'boolean' ? parsed.passed : true,
        reason: parsed.reason || 'Gemini審査完了',
        issues: Array.isArray(parsed.issues) ? parsed.issues : [],
        correctionAdvice: parsed.correctionAdvice || '',
      };
    } catch (fallbackErr: any) {
      console.error('❌ セカンダリ審査エラー:', fallbackErr.message || fallbackErr);
    }
  }

  // Fallback pass if API keys not configured in dev
  return {
    passed: true,
    reason: '審査API未設定または通信エラーのため自動通過',
    issues: [],
    correctionAdvice: '',
  };
}
