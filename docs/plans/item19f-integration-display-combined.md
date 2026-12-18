# 項目19F 統合マップの実験条件を統合する計画

## 対象

共通基準は `c15903a745f775221cf2dafd25395ba1304008f5`。19Aの17件を生バイトで取り込み、19Cの3件、19Dの12件、19Eの11件の追加差分を合流する。19BのREADMEと正式main固有の文言変更は別工程で扱う。正式mainは検証時点で `9ec45ba36a2605c941b1627bf7a096eaa9e77f4a`、分岐点は #178 の `b94083657d18d23cddcfbcc67e51a64d7b8231fe`。

## 統合元と重複箇所

| 元 | 開始HEAD | 追跡変更 | 未追跡 | 寄与 |
|---|---|---:|---:|---|
| 19A | 共通基準 | 11 | 6 | 保存・設定取得・冪等性・マイグレーション |
| 19C | 共通基準 | 11 | 8 | 参照とキット一覧、通信なしのスキップ表示 |
| 19D | 共通基準 | 16 | 12 | 由来判定、編集と提出済み配色 |
| 19E | 共通基準 | 20 | 8 | 研究JSONとExcel、整合性検証 |

マニフェストで40ファイルの固有パスを確定した。ファイル単位の統合元とSHA-256は項目19F専用の検証出力に記録する。`MapPage.tsx` は19A版を比較元に、資料表示と配色の両方を保持する。`backend/src/index.ts` は共通基準を比較元に、学習者の由来取得と研究出力の例外処理を合流する。その他は照合済みの各ファイルを取り込む。

## 開始制限と確認

1. 19Aの17ファイルをコピー直後にSHA-256で照合する。各元ツリーは読み取り専用扱いとし、成果物の上書きを防ぐ。
2. 前後端の型検査とビルドを通し、現在の実施の資料、配色、出力を確認する。正常の4組と両NULLを維持し、片側NULLや未知の値は拒否する。
3. 19Aの暫定開始拒否と案内を置き換える。既存の研究者権限、実施状態、参加者、教材、期限、書き込みフラグ、同じ要求の受付を維持する。不整合な格納値は拒否する。
4. A〜Dを通常・リハーサル・リハーサルKBスキップで独立作成する。同じ人工操作を適用し、参照GET、計算済み配色、移動・リンク・マージ／再マージ・解除・履歴、保存、再読込、再認証、提出、研究データを照合する。両NULLは既存挙動と比較する。
5. 実施とSessionの設定、マップ構造、由来、提出イベント、操作ログ、個別・実施JSON、11シートのExcelの対応を確認する。回帰は独立した人工DBとブラウザープロファイルに分離する。70項目は専用の新規DBで単一試行を記録する。
6. 最終SHA-256、実測時間、比較画像、競合解消、失敗・未確認事項、専用リソースの片付けを19Gへ引き継ぐ。

復旧時は新規の設定付き実施の書き込みを停止できる。明示設定を含むDBでは対応版の読み取りと描画を保ち、スキーマを削除する復旧は今回の範囲外。正式main、研究環境、本番の操作は個別承認とする。

## 進捗

共通基準、各引き継ぎのSHA-256、実ファイル、既存の未ステージ状態、正式mainとの分岐を確認した。19F専用worktreeを作成し、既存成果物と分離した出力先を用意した。

## 実装と確認の記録

- 開始APIは行ロック、研究者権限、実施状態、参加者登録、受付を維持する。明示4条件と従来の両NULLは開始可能とし、不正な格納値は409になる。新規に設定を書き込むスイッチは従来どおり既定無効で、確定済み要求の再送を妨げない。
- キットのみとKBスキップでは現行学習者の参照用GETが発生しない。KB正式提出の統合マップは従来どおり初回にキットを設定できる。統合マップの初期生成方法は同じ。配色は実施の設定と既存の由来を読む。
- 研究JSONの設定とExcelのOverview末尾2行に、実施で保存した値を記録する。出力の既存11シート、既存列、API契約、仮名IDと由来を維持する。実際の参照行動の推測に用いない。
- 完全削除・パスキーの回帰は、人工DBだけに承認済み設定列を用意してから、旧削除マイグレーションの前後を順次検証する。承認済み設定マイグレーションの正順適用は19Aと70項目の回帰で確認する。
- 通常の前方移行はマイグレーションを反映してから、対応APIとフロントエンドに揃える。教材・実施・データを本番に適用する前に、対象の研究計画と公開手順の承認を得る。

## ファイル単位の統合

| ファイル | 元 | 内容 |
|---|---|---|
| `backend/migrations/1791370000000_add_integration_display_settings.js` | A | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `backend/package.json` | A | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `backend/src/completed-session-maps.ts` | D | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `backend/src/experiment-execution.ts` | A | 明示設定の暫定拒否を解除し、既存の開始条件を維持 |
| `backend/src/experiment-participant-access.ts` | A | 不整合な設定に限って開始操作を拒否できるよう更新 |
| `backend/src/experiment-research.ts` | E | 19Eの実施JSON・Excelと共有の格納値検証 |
| `backend/src/experiment-run-management.ts` | A | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `backend/src/experiment-run-routes.ts` | A | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `backend/src/index.ts` | D・E | 19Dの由来投影と19Eの出力エラー処理を三者比較で統合 |
| `backend/src/integration-display-settings.ts` | A | 実施開始と研究出力で保存値の同じ検証を使用 |
| `backend/src/integration-node-color.ts` | D | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `backend/src/research-export.ts` | E | 19Eの個別JSONと共有の格納値検証 |
| `backend/src/research-workbook.ts` | E | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `backend/src/scripts/experiment-research-checks.ts` | E | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `backend/src/scripts/experiment-research-failure-checks.ts` | E | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `backend/src/scripts/research-workbook-api-checks.ts` | E | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `backend/src/scripts/verify-display-settings-research-export.ts` | E | 公開する開始APIを使って旧版と出力を比較 |
| `backend/src/scripts/verify-integration-display-settings.ts` | A | 既存の開始ガードと開始の受付、正常な開始を検査 |
| `backend/src/scripts/verify-integration-node-color.ts` | D | 実APIの通常・リハーサル・KBスキップ12条件と旧NULL、由来と出力の比較 |
| `backend/src/sessions.ts` | A | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `docs/plans/item19a-integration-display-settings.md` | A | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `docs/plans/item19c-integration-kit-display.md` | C | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `docs/plans/item19d-integration-node-color.md` | D | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `docs/plans/item19e-integration-display-export.md` | E | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `docs/research-event-export.md` | E | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `docs/research-workbook-11-sheets.md` | E | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `frontend/scripts/verify-integration-display-settings-browser.ts` | A | 研究者のログイン、作成と開始を各実施区分4条件で検査 |
| `frontend/scripts/verify-integration-kit-display-browser.ts` | C | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `frontend/scripts/verify-integration-node-color-browser.ts` | D | 実ブラウザーの配色、再認証、参照要求、画像比較を検査 |
| `frontend/scripts/verify-integration-node-color-policy.ts` | D | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `frontend/src/CompletedSessionMaps.tsx` | D | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `frontend/src/ExperimentParticipantsPage.tsx` | A | 開始表示の文言を実際の不整合に対応 |
| `frontend/src/ExperimentRunsPage.tsx` | A | 作成時固定と適用範囲を表示 |
| `frontend/src/MapPage.tsx` | A・C・D | 19Aの条件スコープを基準に19Cの資料と19Dの配色を三者比較で統合 |
| `frontend/src/SessionFlowPage.tsx` | D | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `frontend/src/design-system.css` | D | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `frontend/src/experiment-run-detail.css` | A | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `frontend/src/experiment-runs.css` | A | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `frontend/src/integration-display-settings.ts` | A | 不整合時の表示 |
| `frontend/src/integration-node-color.ts` | D | 未コミットの引き継ぎをSHA-256で照合して取り込み |
| `backend/src/scripts/run-deletion-fixtures.ts` | 19F | 検証用DBの設定列準備。削除・パスキーの既存検査を維持 |
| `docs/plans/item19f-integration-display-combined.md` | 19F | この計画と合流記録 |

## 検証結果と引き継ぎ

- 実APIとChromiumで、通常4件、リハーサルのKB正式提出4件、KBスキップ4件、両NULLの旧実施1件に成功した。編集と提出済み画面の計26枚を保存した。キットのみとKBスキップは参照用KB GET 0件、全条件の参照用SB GETは0件。各経路の統合提出成功イベントは1件。
- 研究者画面で通常・リハーサル各4条件を作成し、開始前後の登録と設定固定を確認した。研究JSON・Excelの値、既存セル、旧NULL、由来、保存座標を照合した。
- Windows Node 24.22.3の単一試行は人工DB70/70項目。スイート本体38分51秒、準備・追加確認・片付けを含め39分59秒。提出結果150件、KB参照84条件、マップ比較56条件、操作コード14条件も独立実行で成功した。
- 専用人工DB18試行のコンテナとボリュームの片付けを確認した。研究責任者の判断と公開権限は19G以降に引き継ぐ。正式Ubuntu CIの実測は、承認を得て別途確認する。
