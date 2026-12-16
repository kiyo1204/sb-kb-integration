# 統合マップ時間設定の配信と復旧

基準mainは 0dbb38788d9c937de9faaa178ba60e60eb67efe6。前方移行は `1791340000000_separate_integration_duration`。Bの実施削除は正式合流時の後続番号を使用する。共有箇所は `ExperimentRunsPage.tsx`、`experiment-run-management.ts`、実施・登録・端末・開始終了の回帰、DBの実施・参加者関連制約。実施の削除と登録・開始の競合では既存の実施行ロックと制約の順序を維持し、NULL教材のモード検証や監査をバイパスさせない。

## 配信順序

1. 実施中の研究への適用可否、対象版、DBバックアップと復元可否、実行中のR05、全API・ワーカー・ブラウザーの配信範囲を確認する。新規の教材完成とR05開始を切替中は停止する。既存セッションを互換APIへルーティングする。前方DDLのロック時間は人工の復元環境で確認する。
2. マイグレーションを適用し、旧完成版・旧実施・参加者・完成済みR05の値を照合する。アプリ用ロールにR05の新列のSELECT・INSERTを許可し、UPDATEが拒否されることを照合する。マイグレーション履歴51件時点のACL検査SQLはその時点を対象とする。今回の列だけの追加適用・照合には [integration-duration-acl.sql](../scripts/production-db/integration-duration-acl.sql) を使う。承認済み接続でDB名とロール名を明示し、既定の確認モードと適用を分ける。適用時だけ `apply_acl=1` を明示する。
3. 互換APIを `STAGE1_NULL_INTEGRATION_SECONDS_WRITES=0` で全台に配信する。期限付き実施の追加登録・再認証、既存R05の再開、最新管理UIの停止案内を照合する。旧APIへの流入、モード・DDL・ACL不整合、再認証や保存の障害があれば有効化を止める。新しい画面を公開する前に実行中のR05を扱う互換経路を確保する。
4. 旧API・旧ワーカーを経路から外してから、承認されたプロセスにだけ `1` を設定する。設定解除は `0` と同じ。既存ComposeのAPIへの受け渡しも既定は無効。GitHub Actions案の `1` は専用人工DB suiteの1ステップに限定する。30分・20分のジョブ上限は維持する。

## 再停止

| 操作 | 未設定または0 |
| --- | --- |
| 新形式の下書きを作成・編集・保存 | 可。本文を保持して完成の停止理由を表示 |
| NULL教材の初回完成 | 停止。確定済み/同一キーの再送は可 |
| 値のある既存下書きの完成 | 可。値は固定 |
| 独立秒数の新規R05開始 | 停止。入力秒数を保持。確定済み/同一キーの再送と既存実行の再開は可 |
| 値付き完成教材への旧形式R05開始 | 移行互換として可。新画面の開始は独立設定を要求 |
| 完成済みNULL教材を使う通常・リハーサル実施作成と登録 | 互換APIで可。事故対応でこれも止める場合は研究者側の入口を一時停止 |
| 新旧参加者の認証、保存、再取得、提出 | 互換APIで可。旧timed実施の自動提出を維持 |


教材の完成条件応答は `publicationPaused`、R05状態の応答は `independentStartEnabled` を返す。状態確認後に設定が切り替わった場合、初回要求はそれぞれ `material_publication_paused`、`r05_duration_disabled` の503を返す。同一キーで確定済みの処理は既存の受付結果を返す。新画面は下書き本文や入力済み秒数を保持したまま案内を更新する。
新形式の完成版・参加者・独立R05が一度でも保存された後は、互換APIと移行後DBを保持して `0` で運用する。旧APIへ戻す判断は、新形式の保存が一件もないことを確認できる段階に限定する。復旧で旧実施への秒数埋め合わせや逆DDLは行わない。必要なバックアップ復元は、復元点以後の受付・提出・R05の取扱いを決めてから別承認で行う。

## 研究出力

個別JSONの `experiment.integrationSeconds` と実施JSONの `sessions[].experiment.integrationSeconds` は正の整数またはnull。実施単位のモードは `run.integrationDeadlineMode`、個別では `experiment.integrationDeadlineMode` を参照する。判定はモードを先に評価する。値付き旧教材による `manual_only` も存在し、nullは制限時間外や0秒に換算しない。既存のCSV18列、研究Excel11シート、閲覧用操作ログExcel、由来 `CLONED_FROM` と `IMPORTED_FROM`、対象を指定しない既存集計でのリハーサル除外を維持する。

合成人工例の抜粋。実データの移送を必要としない。

```json
{
  "timedIndividual": {"experiment":{"integrationDeadlineMode":"timed","integrationSeconds":240}},
  "manualIndividual": {"experiment":{"integrationDeadlineMode":"manual_only","integrationSeconds":null}},
  "timedRun": {"run":{"integrationDeadlineMode":"timed"},"sessions":[{"experiment":{"integrationDeadlineMode":"timed","integrationSeconds":240}}]},
  "manualRun": {"run":{"integrationDeadlineMode":"manual_only"},"sessions":[{"experiment":{"integrationDeadlineMode":"manual_only","integrationSeconds":null}}]}
}
```

外部のJSON Schema、Power Query、BI、R、Pythonでnullable型を受け入れ、nullの除外や0への置換、整数の有無だけによるモード判定、nullを使用した締切算出が起きないことを人工例で確認する。実験版SHA、日時、対象実施、分析ツール版を記録する。

### 新旧R05開始要求の見分け方

新方式クライアントは X-R05-Duration-Contract に1を指定し、開始の本文に独立秒数を明示する。省略は設定値や旧教材の秒数にかかわらず400となるため、初回送信と再送の両方で値を保持する。無効状態で新規開始の操作は止まるが、確定済みの処理は同じキーと同じ実行ID・秒数で再送でき、進行中のテストの操作も継続できる。旧方式は値付き完成版に限りヘッダーなし・秒数なしで開始・再送できる。旧ブラウザーから独立秒数だけを送る要求は409で拒否する。
