import { GoogleGenerativeAI } from '@google/generative-ai';
import { buildStandardHubPrompt, PromptContext } from '../prompts/standard-prompt';
import { buildMedicalHubPrompt } from '../prompts/medical-prompt';
import { factCheckMedicalPost, FactCheckResult } from './fact-checker';
import { config } from '../config';

export interface HubPostGenerationResult {
  title: string;
  postText: string;
  theme?: string;
  themeReason?: string;
  primaryInfo?: string;
  isMedical: boolean;
  factCheck: FactCheckResult;
  modelUsed: string;
}

export function parseGeneratedSections(rawOutput: string): {
  theme: string;
  themeReason: string;
  title: string;
  body: string;
  primaryInfo: string;
} {
  const getSection = (headerName: string, nextHeaders: string[]): string => {
    const headerPattern = new RegExp(`【${headerName}】\\s*`, 'i');
    const match = rawOutput.match(headerPattern);
    if (!match || match.index === undefined) return '';

    const startIdx = match.index + match[0].length;
    let endIdx = rawOutput.length;

    for (const nextH of nextHeaders) {
      const nextPattern = new RegExp(`【${nextH}】`, 'i');
      const searchSub = rawOutput.slice(startIdx);
      const nextMatch = searchSub.match(nextPattern);
      if (nextMatch && nextMatch.index !== undefined) {
        const candidateEnd = startIdx + nextMatch.index;
        if (candidateEnd < endIdx) {
          endIdx = candidateEnd;
        }
      }
    }

    return rawOutput.slice(startIdx, endIdx).trim();
  };

  const theme = getSection('今回選んだテーマ', ['このテーマを選んだ理由', 'タイトル', '本文']);
  const themeReason = getSection('このテーマを選んだ理由', ['タイトル', '本文', 'この記事で使用した一次情報']);
  const title = getSection('タイトル', ['本文', 'この記事で使用した一次情報']);
  let body = getSection('本文', ['この記事で使用した一次情報']);
  const primaryInfo = getSection('この記事で使用した一次情報', []);

  if (!body) {
    body = rawOutput.trim();
  }

  return {
    theme,
    themeReason,
    title: title || '親ハブ記事',
    body,
    primaryInfo,
  };
}

export async function generateHubArticle(
  ctx: PromptContext,
  isMedical: boolean
): Promise<HubPostGenerationResult> {
  const geminiKey = config.ai.geminiApiKey;

  // 🛡️ APIキー未設定時のローカルモック生成（開発環境でのパイプライン停止を防止）
  if (!geminiKey) {
    console.warn(`ℹ️ [ローカル検証モード] GEMINI_API_KEY未設定のため、高品質モック下書きを生成します: ${ctx.shopName}`);
    const mockTitle = `【${ctx.shopName}の原点と仕事への考え方】お客様に寄り添う私たちの3つの基準`;
    const mockBody = `${ctx.shopName}では、地域の皆様の暮らしや事業を支えるため、お客様一人ひとりに寄り添った誠実なサポートと質の高いサービス提供を徹底しています。

長年培ってきた経験と一次情報に基づき、当店が大切にしている3つのこだわりをご紹介します。

・誠実で透明性の高いサービス：ルールの遵守と確かな品質を最優先にし、お客様に安心していただける環境を整えています。

・丁寧な個別サポート：お客様それぞれの背景やお悩みを詳しくお聞きし、最適な解決策とご提案をいたします。

・継続的な品質向上と適応：常に最新の技術とノウハウを取り入れ、末長く信頼される店舗づくりに努めています。

地域の皆様の課題やお悩みに寄り添い、確かな安心と成果をお届けいたします。

『詳細』ボタン、またはプロフィールのウェブサイトリンクからお気軽にお問い合わせください。`;

    return {
      title: mockTitle,
      postText: mockBody,
      theme: 'C｜変わらず大切にしていること',
      themeReason: '創業時からの姿勢とお客様への価値提供方針を伝えるため。',
      primaryInfo: '誠実なサービスと継続的品質向上へのこだわり。',
      isMedical,
      factCheck: {
        passed: true,
        reason: 'ローカルモック通過',
        issues: [],
        correctionAdvice: '',
      },
      modelUsed: 'mock-local',
    };
  }

  const genAI = new GoogleGenerativeAI(geminiKey);
  const primaryModelName = 'gemini-2.5-flash';
  const fallbackModelName = 'gemini-1.5-flash';

  let currentAdvice = '';
  let finalParsed = {
    theme: '',
    themeReason: '',
    title: '親ハブ記事',
    body: '',
    primaryInfo: '',
  };
  let finalFactCheck: FactCheckResult = {
    passed: true,
    reason: '',
    issues: [],
    correctionAdvice: '',
  };
  let modelUsed = primaryModelName;

  const maxAttempts = isMedical ? 2 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const promptText = isMedical
      ? buildMedicalHubPrompt(ctx, currentAdvice)
      : buildStandardHubPrompt(ctx);

    let generatedText = '';

    try {
      const model = genAI.getGenerativeModel({ model: primaryModelName });
      const result = await model.generateContent(promptText);
      generatedText = result.response.text().trim().replace(/```/g, '');
    } catch (err: any) {
      console.warn(`⚠️ ${primaryModelName} 呼び出しエラー。${fallbackModelName} にフォールバックします:`, err.message || err);
      modelUsed = fallbackModelName;
      const fallbackModel = genAI.getGenerativeModel({ model: fallbackModelName });
      const result = await fallbackModel.generateContent(promptText);
      generatedText = result.response.text().trim().replace(/```/g, '');
    }

    finalParsed = parseGeneratedSections(generatedText);

    if (isMedical) {
      console.log(`🩺 [医療広告GL審査 試行 ${attempt}/${maxAttempts}] ${ctx.shopName}`);
      finalFactCheck = await factCheckMedicalPost(finalParsed.body, ctx.shopName);

      if (finalFactCheck.passed) {
        console.log(`✅ 医療広告ガイドライン審査 合格: ${finalFactCheck.reason}`);
        break;
      } else {
        console.warn(`⚠️ 医療広告ガイドライン審査 指摘あり:`, finalFactCheck.issues);
        currentAdvice = finalFactCheck.correctionAdvice || finalFactCheck.issues.join('、');
      }
    } else {
      break;
    }
  }

  return {
    title: finalParsed.title,
    postText: finalParsed.body,
    theme: finalParsed.theme,
    themeReason: finalParsed.themeReason,
    primaryInfo: finalParsed.primaryInfo,
    isMedical,
    factCheck: finalFactCheck,
    modelUsed,
  };
}
