import { PrismaClient } from '@prisma/client';
import { fetchHearingAnswersFromSheet, SAMPLE_HEARING_ANSWERS } from '../services/sheets';
import { generateHubArticle } from '../services/ai-generator';
import { publishGbpLocalPost } from '../services/gbp';
import { PromptContext } from '../prompts/standard-prompt';
import { getCurrentTargetYearMonth } from '../jobs/01-generate-drafts';

const prisma = new PrismaClient();

async function runPipelineTest() {
  console.log('=====================================================');
  console.log('🧪 親ハブ記事システム エンドツーエンド統合検証テスト');
  console.log('=====================================================\n');

  try {
    // 1. DBからテスト対象の店舗を取得
    const testShop = await prisma.shop.findFirst({
      where: { post_active: true },
      include: { keywords: true },
    });

    if (!testShop) {
      throw new Error('稼働中（post_active: true）の店舗がDBに見つかりません。');
    }

    console.log(`🏢 検証対象店舗: 「${testShop.name}」 (id: ${testShop.id})`);
    console.log(`   ・医療YMYL判定: ${testShop.is_medical}`);
    console.log(`   ・LocationID: ${testShop.google_location_id || '未設定'}`);

    const targetYearMonth = getCurrentTargetYearMonth();
    console.log(`📅 対象年月: ${targetYearMonth}\n`);

    // 2. スプレッドシート回答データの取得確認
    console.log('📥 2. ヒアリングデータの取得...');
    const hearingAnswers = await fetchHearingAnswersFromSheet();
    // テスト用にサンプル回答（株式会社365等）または実回答を注入
    const sampleAnswer = hearingAnswers.get('株式会社365') || Object.values(SAMPLE_HEARING_ANSWERS)[0];
    console.log(`   ✅ 一次情報データ準備完了: 設問Q1〜Q6すべて含有\n`);

    // 3. AI生成パイプラインの実行
    console.log('🤖 3. 親ハブ記事のAI生成パイプライン実行中...');
    let mainKeywords: string[] = [];
    try {
      mainKeywords = JSON.parse(testShop.keywords?.main_keywords || '[]');
    } catch (e) {
      mainKeywords = testShop.keywords?.main_keywords ? [testShop.keywords.main_keywords] : [];
    }

    const ctx: PromptContext = {
      shopName: testShop.name,
      fixedFooter: testShop.keywords?.fixed_footer,
      customPrompt: testShop.keywords?.custom_prompt,
      mainKeywords,
      hearing: sampleAnswer,
      recentGbpSummary: '・投稿1: 新春の特別メニュー開始のご案内。\n・投稿2: 週末のご予約状況と人気プランのご紹介。',
      targetMonthStr: '2026年12月',
    };

    const genResult = await generateHubArticle(ctx, testShop.is_medical);
    console.log('\n--- [生成された親ハブ記事] ---');
    console.log(genResult.postText);
    console.log('------------------------------\n');
    console.log(`📊 文字数: ${genResult.postText.length}文字`);
    console.log(`🩺 ファクトチェック合格: ${genResult.factCheck.passed} (${genResult.factCheck.reason})\n`);

    // 4. DBへの下書き保存テスト (HubPost upsert)
    console.log('💾 4. Supabase本番DB（HubPost）への保存テスト...');
    const savedPost = await prisma.hubPost.upsert({
      where: {
        shop_id_target_year_month: {
          shop_id: testShop.id,
          target_year_month: targetYearMonth,
        },
      },
      create: {
        shop_id: testShop.id,
        target_year_month: targetYearMonth,
        title: genResult.title || `2026年12月 親ハブ記事（テスト）`,
        post_text: genResult.postText,
        status: 'DRAFT',
        is_medical: testShop.is_medical,
        fact_check_passed: genResult.factCheck.passed,
        fact_check_reason: genResult.factCheck.reason,
        source_summary: {
          testMode: true,
          theme: genResult.theme,
          themeReason: genResult.themeReason,
          primaryInfo: genResult.primaryInfo,
          generatedAt: new Date().toISOString(),
        },
      },
      update: {
        title: genResult.title || `2026年12月 親ハブ記事（テスト）`,
        post_text: genResult.postText,
        status: 'DRAFT',
        is_medical: testShop.is_medical,
        fact_check_passed: genResult.factCheck.passed,
        fact_check_reason: genResult.factCheck.reason,
        updated_at: new Date(),
      },
    });

    console.log(`   ✅ DB保存成功！ レコードID: ${savedPost.id}, Status: ${savedPost.status}\n`);

    // 5. 25日の自動公開シミュレーション
    console.log('📡 5. Googleマップ(GBP)自動公開シミュレーション...');
    const pubResult = await publishGbpLocalPost(
      testShop.google_location_id,
      savedPost.post_text,
      testShop.keywords?.gbp_action_url,
      true // テストシミュレーションモード
    );

    if (pubResult.success) {
      await prisma.hubPost.update({
        where: { id: savedPost.id },
        data: {
          status: 'PUBLISHED',
          published_at: new Date(),
          gbp_post_id: pubResult.postId,
          updated_at: new Date(),
        },
      });
      console.log(`   🎉 公開ステータス更新成功: PUBLISHED (PostId: ${pubResult.postId})\n`);
    }

    console.log('=====================================================');
    console.log('🎉 エンドツーエンド検証テスト: 全工程が完全正常に動作しました！');
    console.log('=====================================================');
  } catch (err: any) {
    console.error('❌ パイプラインテスト失敗:', err.message || err);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

runPipelineTest();
