# 365VOICE 親ハブ記事（毎月25日GBP自動投稿システム）開発・運用ガイド (AGENTS.md)

本ドキュメントは、365VOICEの稼働店舗に対して毎月25日昼12:00にGoogleビジネスプロフィール（GBP）へ「親ハブ記事」を自動投稿する独立マイクロサービス（`/Users/kentosada/dev/oyahub`）の要件定義、データベース設計、API仕様、プロンプト設計、および運用フローの記録です。

---

## 1. プロジェクト目的と全体業務フロー

日々の通常投稿（朝9:00等に日次下書きスライド運用）とは別に、**毎月1回固定で「25日昼12:00」に店舗の強みや月次トピックをまとめた【親ハブ記事】をGoogleビジネスプロフィール（GBP）へ自動投稿する独立システム**です。
既存の365VOICEに影響を与えないよう、別リポジトリ・独立マイクロサービスとして開発・運用します。

```text
[毎月10日〜22日] ヒアリング回収フェーズ (顧客対応T)
   Googleフォーム ➔ 専用スプレッドシート（通常版 / YMYL版）に集約
   ※店舗名はDB（Shop.name）と完全一致するプルダウン選択
       │
       ▼
[毎月23日 深夜/早朝] 自動集約＆下書き生成フェーズ (システムバッチ)
   ① Google Sheets APIで最新回答行を取得（カラム名ベース読込、タイムスタンプ最新行採用）
   ② Google Business Profile APIから直近1ヶ月の「最新情報（localPosts）」投稿群を取得・要約（今月の活動実績・注力トピック）
      ※店舗公式HPのクローリングは不要（GBPの最新情報投稿とヒアリングシートの一次情報のみで高精度に構成）
   ③ Shop.is_medical に基づきAIプロンプトを分岐:
      - false: 通常親ハブプロンプト (Gemini 3.6/3.5 Flash)
      - true:  YMYL親ハブプロンプト (Gemini) ＋ 医療広告ガイドライン審査 (Claude 5.5 Haiku)
   ④ HubPost テーブルに下書き保存 (status: DRAFT)
       │
       ▼
[毎月23日〜24日] 確認バッファフェーズ
   管理画面等で下書きプレビュー・手動修正が可能（修正がなければそのまま公開）
       │
       ▼
[毎月25日 昼12:00] Googleマップ自動公開フェーズ (システムバッチ)
   スケジューラー起動 ➔ GBPへ親ハブ記事を自動投稿 (status: PUBLISHED)
   ※日次通常投稿とのAPI競合を避けるため「昼12:00」実行
```

---

## 2. インフラ・共有データベース情報

新規PostgreSQLの追加契約は行わず、既存の共有Supabase DBに親ハブ専用テーブル（`HubPost`）を追加して相乗りします。
※本番DBへの `HubPost` テーブル追加はDB管理者により反映完了済み（RLS有効・ポリシーなし、Prisma直接接続対応）。`Shop.is_medical`（BOOLEAN NOT NULL DEFAULT false）も既存DBに存在確認済み。

- **接続先URL (Supabase PostgreSQL)**:
  `DATABASE_URL`（`.env` / Render環境変数に設定）

- **主要な既存参照テーブル**:
  - `Shop`: 店舗アカウント (`id`, `name`, `google_location_id`, `post_active`, `is_medical`, `post_start_date` 等)
  - `ShopKeywords`: キーワード・URL設定 (`fixed_footer`, `custom_prompt`, `gbp_action_url` 等)
  - `Store`: 先方管理テーブル (`voiceShopId`, `surveyFlowMode` 等)
    - `Store.surveyFlowMode === 'SIMPLE'`: 365ボイスライト
    - それ以外: 365ボイス（通常）

---

## 3. Google API / AI 認証情報

- **Google Cloud Platform (OAuth 2.0)**:
  - `GOOGLE_CLIENT_ID`: `.env` / Render環境変数に設定
  - `GOOGLE_CLIENT_SECRET`: `.env` / Render環境変数に設定
  - `GOOGLE_REFRESH_TOKEN`: 既存の365VOICE本番環境と同じリフレッシュトークンを利用（GBP投稿・Sheets読込）
- **文章生成AI**: Google Gemini (`gemini-3.6-flash` / `gemini-3.5-flash`)
- **YMYLファクトチェックAI**: Anthropic Claude (`claude-haiku-5-5`)
  - ※ `sk-ant-usr-` 形式キー利用時は `anthropic-workspace-id: wrkspc_01EhGaJ6J9wC4aaRtM3AcrE2` ヘッダーを付与。

---

## 4. データベース設計（Prismaスキーマ案）

既存テーブル（`Shop`, `ShopKeywords`）を保護しつつ、親ハブ専用の2モデルを追加します。

```prisma
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

enum HubPostStatus {
  DRAFT       // 23日生成完了（確認待ち）
  APPROVED    // 承認済（25日公開対象）
  PUBLISHED   // GBP公開完了
  FAILED      // 公開失敗
  SKIPPED     // スキップ
}

model HubPost {
  id                  String        @id @default(uuid())
  shop_id             String
  target_year_month   String        // 例: "2026-11" (1店舗月1回の一意性を担保)
  title               String?       // 管理用タイトル
  post_text           String        @db.Text // 親ハブ記事本文
  status              HubPostStatus @default(DRAFT)
  is_medical          Boolean       @default(false)
  
  // 審査・ファクトチェック情報
  fact_check_passed   Boolean       @default(true)
  fact_check_reason   String?
  fact_check_issues   Json?         // 指摘事項の配列
  
  // コンテキストスナップショット（監査用）
  source_summary      Json?         // 利用したスプシ回答、GBP投稿要約のスナップショット
  
  // GBP公開結果
  gbp_post_id         String?       // Google localPost ID
  published_at        DateTime?
  error_message       String?
  
  created_at          DateTime      @default(now())
  updated_at          DateTime      @updatedAt

  shop                Shop          @relation(fields: [shop_id], references: [id], onDelete: Cascade)

  @@unique([shop_id, target_year_month])
  @@index([status, target_year_month])
}

model HubHearingAnswer {
  id                String   @id @default(uuid())
  shop_id           String
  target_year_month String   // 例: "2026-11"
  raw_answers       Json     // カラム名:値のマップ
  submitted_at      DateTime?
  created_at        DateTime @default(now())

  shop              Shop     @relation(fields: [shop_id], references: [id], onDelete: Cascade)

  @@unique([shop_id, target_year_month])
}
```

---

## 5. スプレッドシート設計 ＆ 読込仕様（Sheets API）

- **カラム仕様（ヘッダー名ベース）**:
  - `タイムスタンプ` (自動)
  - `店舗名` (必須・`Shop.name` プルダウン選択)
  - `今月のイチオシ・特集テーマ`
  - `アピールしたい強み・こだわり`
  - `お客様へ伝えたいメッセージ`
  - `限定キャンペーン・特典情報`
  - `掲載希望URL（任意）` (未記入時は `ShopKeywords.gbp_action_url`)
- **耐障害・フォールバック仕様**:
  1. カラムの物理位置（列番号）ではなくヘッダー名で動的にマッピング。
  2. 同一店舗の重複回答はタイムスタンプ最新行を採用。
  3. 未回答・空欄項目がある場合：
     - **第1層**: 当該店舗のGBP直近1ヶ月の「最新情報」投稿群から、AIが今月の活動実績・注力トピック・季節感を抽出して要約補填。
     - **第2層**: 前月の `HubHearingAnswer`（前月回答）で継続性を補填。
     ※外部HPのクローリングは行わず、実態のあるGBP最新情報とヒアリングシートの一次情報のみで安定・高速に生成。

---

## 6. マスタープロンプト設計（通常版 / YMYL版）

### 6-1. 通常版親ハブプロンプト
- **目的**: 初見ユーザーにも「店舗の強み」「今月の見どころ」「選ばれる理由」が伝わる総合案内ハブ記事（500〜700文字程度）。
- **入力情報**:
  1. 今月のヒアリング回答（最優先）
  2. 直近1ヶ月のGBP「最新情報（localPosts）」要約（今月の活動実績・歩み）
  3. 店舗基本情報（店舗名、所在地住所、固定CTA）
- **構成**:
  1. 冒頭: 結論ファースト（PREP法）「【今月のテーマ】店舗名＋エリア名＋主要サービス」＋空行
  2. 中盤: 店舗のこだわり・選ばれる理由の構造化（「・」マークの箇条書き3点）
  3. 後半: 今月のイチオシメニューやキャンペーン案内（GBP最新情報やヒアリングに基づく）
  4. 末尾CTA（固定・完全一致）:
     「『詳細』ボタン、またはプロフィールのウェブサイトリンクからお気軽にお問い合わせください。」
- **禁止事項**: 誇大広告・架空の地域名や虚偽事実の捏造、絵文字やマークダウン記号（**や#）の使用禁止。

### 6-2. YMYL・医療版親ハブプロンプト ＆ ファクトチェック
- **対象**: 接骨院・整骨院・クリニック・医院・調剤薬局などの医療・健康関連事業者。
- **禁止表現**:
  - 治癒・効果効能の断定・保証（「絶対治る」「根本改善を保証」「100%安全」など）
  - 誇大・最高級・比較表現（「地域No.1」「最高峰」「唯一」「神の手」など）
  - 虚偽・未確認の医学的断定
- **審査パイプライン (Claude 5.5 Haiku)**:
  - 生成文を Claude 5.5 Haiku に渡し、医療法・医療広告ガイドライン・薬機法に基づき合否審査。
  - `{ passed: boolean, issues: string[], correctionAdvice: string }` をJSON取得。
  - `passed: false` の場合、指摘内容をフィードバックして Gemini で自動再生成（最大2回）。

---

## 7. 実装ロードマップ

1. **環境構築**: `package.json`, `tsconfig.json`, `.env.example` の作成とPrisma初期化
2. **Prismaスキーマ反映**: Supabase DBとの接続確認（`HubPost` テーブルへの読み書き疎通確認）
3. **Coreサービス実装**:
   - `src/services/google-auth.ts` (OAuth2認証)
   - `src/services/sheets.ts` (スプレッドシート読込)
   - `src/services/gbp.ts` (直近1ヶ月の「最新情報」投稿取得＆25日自動公開)
   - `src/services/ai-generator.ts` (Gemini生成)
   - `src/services/fact-checker.ts` (Claude審査)
4. **月次バッチジョブ実装**:
   - `src/jobs/01-generate-drafts.ts` (23日実行用下書き生成)
   - `src/jobs/02-publish-posts.ts` (25日12:00実行用公開)
5. **テスト・疎通確認**: デモ店舗を用いた一連のパイプライン検証（スプシ読込 ➔ GBP最新情報要約 ➔ AI生成 ➔ 下書き保存）
