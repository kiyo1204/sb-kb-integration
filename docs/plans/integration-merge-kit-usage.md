# 統合マップのマージ後のキット使用状態

## 再現と原因

PR #134 のマージコミット `feda282747fa264ed5bf8fd0b6f1ec23d59d3348` を Chromium で再現した。統合練習では初期概念 `practice-sb-photosynthesis` と、キットから配置した同名の「光合成」を選択した。部品IDは `77777777-7777-4777-8777-777777777782`。

| 練習での時点 | 修正前の表示・追加可否・重複 | 修正後の表示・追加可否・重複 |
| --- | --- | --- |
| 配置直後 | 使用済み、追加不可、重複なし | 使用済み、追加不可、重複なし |
| マージ直後 | 使用済み表示が消え、追加可能、別の概念IDで重複 | 使用済み、追加不可、重複なし |
| 保存内容を同じタブで再読込 | 使用済み表示が消え、追加可能、別の概念IDで重複 | 使用済み、追加不可、重複なし |

修正前の配置IDは `practice-integration-kit-78ce50c6-6d87-4afb-b3df-8413d51f58ac`。マージ直後の再配置IDは `practice-integration-kit-6a475967-8d52-48b4-88bf-0033cf1723f2`、再読込後の再配置IDは `practice-integration-kit-5913c6b1-0352-42db-bdd6-0ff332b46452`。修正後の配置IDは `practice-integration-kit-6d27afc0-3fb6-4585-876f-ace57e1ee228`。同じ部品IDをマージ結果 `practice-integration-merged-55d8591e-a3c0-4e74-adfc-edff1f77c305` の保存データで確認した。

練習ではマージ時に元概念を概念配列から取り除く。旧実装はマージ結果に元の概念IDだけを記録しており、一覧表示と追加可否の両方が元概念に付いていた部品IDを見失った。

本編のコードでは元概念の行と `IMPORTED_FROM` が保持される。マップ取得と追加APIは、この非表示行も部品IDに対応する由来で照合する。専用模擬DBの作成は Docker API のアクセス拒否で停止しており、本編の表示・追加・重複は実環境相当の経路で未確認。

## 練習進捗の互換性

基準コミットの形式の進捗を Chromium で新版に読み込み、同じタブの再読込でも保存内容が書き換えられず、概念ID・リンクIDと接続先・達成状況が保持されることを確認した。

| 基準コミットの進捗 | 新版での再開と再読込 | 「光合成」の部品の再追加 |
| --- | --- | --- |
| マージ前 | 元の概念とリンクを表示し、2 / 4 件達成を保持 | 配置済み概念に部品IDがあり、使用済みのため再追加不可 |
| マージ済み | マージ結果と接続済みのリンクを表示し、3 / 4 件達成を保持 | 元概念の部品IDが記録されておらず、使用済みと判定できないため、新しい概念IDで再配置可能 |

マージ済みの旧データについて部品IDを概念名から推定する処理は追加していない。逆方向では、新項目を含む新版の進捗を基準コミットで開くと、旧版は保存データの破損を通知して練習の編集を止める。Chromium で保存文字列がそのまま残ることを確認した。

## 変更と検証

- `IntegrationPractice.tsx` と `practice-progress.ts` で、配置中およびマージ結果に含まれる部品IDを同じ規則で参照する。新しいマージ結果には必要に応じて `mergedKitConceptItemIds` を保存し、多段マージでも引き継ぐ。旧版の練習データも従来どおり読める。旧版のマージですでに失われた概念IDと部品IDの対応は、名前から復元できない。旧版のバリデーターは新項目を含む練習データを受け付けない。
- `verify-rehearsal-ui-browser.ts` に一覧表示、再ドロップ、入れ子のマージ、旧形式の再開と再読込を追加した。マージ結果の名前を未使用の別部品と同名にして、名前で使用状態が変わらないことも確認する。個別の Chromium 操作では、マージに含まれない「二酸化炭素」を削除して同じ部品IDから再配置できることを確認した。
- `verify-experiment-learner-browser.ts` と `verify-experiment-learner.ts` に人工データの本編検証を追加した。配置直後、マージ直後、再読込、解除後について使用状態と重複拒否を確認する。復元した概念を削除して再読込し、再配置後にマージして提出する。ブラウザーで取得したマージ結果ID・配置概念ID・キット部品IDを、提出済みの `MERGED_FROM`、`CLONED_FROM`、`IMPORTED_FROM` と照合する。
- PR 起点の `Research event integrity checks` では、`mock-db-regressions` ジョブが `RESEARCH_BROWSER_CHECKS=1`・`BROWSER_CHANNEL=chromium` で `stage1_mock_ci` の専用DBを作成し、`db:mock suite` から `test:experiment-learner` とそのブラウザーテストを起動する。模擬DBジョブは専用コンテナーとボリュームを片付け、`isolated-research-events` が模擬DBと練習ブラウザーの両ジョブの結果を集約する。実行結果は Draft PR の CI で確認する。
- Chromium の `test:rehearsal-ui-browser` と `test:five-flow-feedback-browser`、バックエンドの `test:merge-release`、`test:undo-redo:unit`、`test:map-mixed-history` は成功した。両方の型検査、対象ファイルの ESLint、`git diff --check` も成功した。模擬DBの起動前に失敗したため、専用DBは作成されず、作成時の空ディレクトリを削除した。
