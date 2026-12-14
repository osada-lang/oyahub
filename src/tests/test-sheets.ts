import { fetchHearingAnswersFromSheet, SAMPLE_HEARING_ANSWERS } from '../services/sheets';

async function main() {
  console.log('🔄 スプレッドシート読込モジュールの検証テストを開始します...\n');

  const answers = await fetchHearingAnswersFromSheet();
  console.log(`📊 取得できた回答数: ${answers.size}件\n`);

  for (const [shopName, ans] of answers.entries()) {
    console.log(`🏢 店舗名: ${shopName}`);
    console.log(`   Q1 (事業・顧客): ${ans.q1_businessAndCustomers.slice(0, 50)}...`);
    console.log(`   Q2 (原点・想い): ${ans.q2_originAndStory.slice(0, 50)}...`);
    console.log(`   Q3 (こだわり)  : ${ans.q3_coreValueAndCommitment.slice(0, 50)}...`);
    console.log(`   Q4 (印象的出来事): ${ans.q4_memorableEvents.slice(0, 50)}...`);
    console.log(`   Q5 (接客・行動): ${ans.q5_dailyMindsetAndAction.slice(0, 50)}...`);
    console.log(`   Q6 (相談・価値): ${ans.q6_commonInquiriesAndKeyPoint.slice(0, 50)}...`);
    console.log('--------------------------------------------------\n');
  }

  console.log('🎉 スプレッドシート読込モジュールのテストが正常に完了しました！');
}

main();
