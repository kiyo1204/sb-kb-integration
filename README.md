# Stage 1研究用学習システム — SB/KB Integration

授業後の概念マップの作成・再構成を支援し、学習過程を研究者が検証できるようにする**開発・模擬研究用プロトタイプ**です。Scratch-Build、Kit-Build、統合マップ、操作履歴、研究イベント、研究者向け分析・出力を扱います。

> [!WARNING]
> **実研究データ・本番研究への利用は想定していません。** 既定構成はローカル開発用で、HTTPSや研究者ごとのアカウント分離は備えていません。実参加者の情報や本番DBを使って検証しないでください。

## 目次

- [システム概要](#システム概要)
- [クイックスタート](#クイックスタート)
- [学習フローと操作練習](#学習フローと操作練習)
- [参加者Sessionの登録取消](#参加者sessionの登録取消)
- [研究データと出力](#研究データと出力)
- [開発・テスト](#開発テスト)
- [実験用4活動フローの有効化](#実験用4活動フローの有効化)
- [LANでの模擬利用](#lanでの模擬利用)
- [安全上の注意と運用制約](#安全上の注意と運用制約)
- [関連ドキュメント](#関連ドキュメント)

## システム概要

| 項目 | 内容 |
| --- | --- |
| フロントエンド | React / TypeScript / Vite |
| API | Express / TypeScript |
| データベース | PostgreSQL |
| 起動 | Docker Compose |
| ローカル画面 | <http://localhost:5173>（既定） |
| 主要な利用者 | 学習者、研究者 |
| 対象用途 | ローカル開発、合成データを用いた模擬実験、研究イベントの検証 |

学習者は、割り当てられたアクセスコードで自分のSessionを開き、学習活動とマップ操作を行います。研究者は教材・実施・参加者の管理、マップの状態や履歴の確認、手動評価、JSON/CSV/Excel出力を行えます。API側で利用者の役割とSessionへのアクセス権を検証します。

### 主な機能

- Concept / Link の作成・編集・移動・削除・接続・再接続、Kit部品の取り込み、Conceptの統合
- 学習者のUndo / Redo、研究者による保存済み履歴の再生、初期スナップショットとProvenanceの追跡
- Kit-BuildのGoal Mapとの一致確認（**明示的な確認操作時**）。一致結果を学習の総合点数として扱いません
- 研究イベント・操作ログの取得、未送信データの再送と受信状態の確認
- 研究者向け分析、JSON / CSV、実施単位の**11シートExcel**出力
- 旧プロトコルの既存データ・操作履歴との互換性

## クイックスタート

### 必要なもの

- Git
- Docker Desktop（Docker Compose v2を含む）
- PowerShell（以下はWindowsでの例）

通常のDocker起動では、Node.jsやPostgreSQLをホストPCへ個別にインストールする必要はありません。ホスト上でテストを実行する場合は、Node.jsと各ディレクトリのnpm依存関係が別途必要です。

### 1. 設定ファイルを準備

リポジトリのルートで実行します。

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
$bytes = New-Object byte[] 48
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
[Convert]::ToBase64String($bytes) # 出力を .env の RESEARCHER_API_TOKEN に設定
$rng.Dispose()
```

`.env` の `RESEARCHER_API_TOKEN` に**32文字以上のランダムな秘密値**を設定してください。設定しないとAPIは起動できません。`.env`、トークン、DBパスワードはGitへコミットしないでください。

既定では `FRONTEND_BIND_ADDRESS=127.0.0.1` です。APIとDBのホスト公開もループバックに限定されています。`.env.example` のDBパスワードは開発専用の例です。

### 2. 初回起動とDB移行

```powershell
$ErrorActionPreference = 'Stop'
docker info
if ($LASTEXITCODE -ne 0) { throw 'Docker is unavailable; stop' }
docker compose up -d --wait db
if ($LASTEXITCODE -ne 0) { throw 'Database did not start healthy; stop' }
docker compose run --rm --no-deps api npm run db:migrate -- up
if ($LASTEXITCODE -ne 0) { throw 'Database migration failed; stop' }
docker compose up --build -d --wait api frontend
if ($LASTEXITCODE -ne 0) { throw 'API or Web did not start healthy; stop' }
docker compose exec api npm run db:seed:dev
if ($LASTEXITCODE -ne 0) { throw 'Development seed failed; stop' }
```

既存の `.env` は上書きしません。.envを新規作成した場合は、起動前にPostgreSQL名・ユーザー・パスワードと研究者コードを設定します。研究者コードは上のPowerShell 5.1対応コマンドで生成できます。DBだけを正常化まで起動し、一時APIコンテナーで現在のコードに含まれる未適用migrationを適用して成功を確認してから、常駐APIとWebを起動します。これにより、新しいKit-Buildフィードバック設定を含むmigrationもAPI・Web起動前に適用されます。どのコマンドも失敗したら、その場で停止し、後続コマンドへ進まないでください。実研究DBには適用しないでください。

`db:seed:dev` は開発用Goal Map / Kitを登録します。既存DBでの再実行が必要かは用途を確認してください。実施区分の既定値は通常実施です。

### 3. ブラウザーを開く

<http://localhost:5173> にアクセスし、研究者コードでログインします。研究者画面から教材・Kit、実施、参加者を準備し、発行した**学習者用コード**を学習者へ渡します。研究者コードは学習者に共有しません。

### 4. 再開と停止

```powershell
# 停止（DBデータを保持）
docker compose down
```

停止した環境を再開するときは `docker compose up -d --wait` を使います。通常LANでは `scripts/stop-lan.ps1` で停止し、再開時は `scripts/start-lan.ps1` を実行してください。コードを更新して新しいmigrationが含まれる場合は、API・Webを起動する前に上の「初回起動とDB移行」と同じ順序でDB起動・migrationを済ませてからLAN起動スクリプトを使います。

統合マップの期限設定を追加する版への切替では、実施の新規作成をいったん止め、旧APIを全台停止して自動提出ジョブが終了したことを確認してください。DB移行を済ませて新版API・Webを起動し、旧APIが残っていないことを確認してから期限なし実施を作成します。作成後の復旧には、保存済みの期限なし設定を認識して自動提出から除外できる版を使ってください。

**`docker compose down -v` は実行しないでください。** `docker compose down` はコンテナーを停止・削除しますが、名前付きの `postgres_data` ボリュームを保持します。データを保持したまま停止・再開できます。DBを消す `down -v` やリセットは行わないでください。通常の停止にリセットや破壊的migrationを組み込まないでください。

## 学習フローと操作練習

このリポジトリには、作成するSessionの種類により**異なるフロー**があります。混同しないようにしてください。

### Stage 1の新規Session：5活動（`STAGE1_5`）

1. 動画視聴
2. 学習者マップ作成（Scratch-Build）
3. Kit-Build
4. 統合マップ作成
5. アンケート（自由記述・単一選択・段階評価）

新規作成時に実験群・統制群は設定せず、`study_group` は `null` です。Scratch-Buildの初期概念は選ばれたKitの一部から配置され、初期概念は移動・リンク接続できますが名前変更・削除はできません。Kit-Buildの一致判定は確認ボタンを押したときに表示され、提出時はサーバーが最新の保存内容を判定します。この版で新しく作成する通常実施とリハーサル実施では、統合マップに制限時間はありません。「続ける」で作業を再開でき、学習者が「最終提出」してから「次へ」で完了します。作成済みの実施は、後から登録した参加者も含めて従来の制限時間と自動提出を維持します。教材の秒数は期限ありの実施とR05検証に使われます。

旧 `STAGE1_4`（4活動）・`STAGE1_6`（群別6活動）の記録・条件・評価は保持します。旧評価 `assessment` と新アンケート `survey` は別の項目です。[詳細仕様](docs/session-flow-survey.md)を参照してください。

### 実験用の4活動（`SBKB_INTEGRATION_V1`）

**授業・動画 → Scratch-Build → Kit-Build → 統合マップ**の実施フローです。教材の完成登録・実施作成・参加者登録を行い、研究者が実施開始を確定します。通常Composeでは**既定で無効**です。有効化の条件は後述します。

## 参加者Sessionの登録取消

実験用4活動（`SBKB_INTEGRATION_V1`）では、研究者の実施詳細ページ「セッションの削除」から、**準備中・未開始・端末未接続・学習記録なし**の参加者Sessionに限り、確認付きで**登録取消（論理削除）**できます。実施開始後や、端末登録候補・学習記録のあるSessionは取り消せません。サーバーとDBが最終条件を検証します。

取消後のアクセスコードは失効し、当該Sessionは通常の参加者一覧・登録人数・実施単位の `research.json` / `research.csv` / **11シート `research.xlsx`** の対象から外れます。一方、**Session・Stage・登録対応・監査記録は物理削除しません**。「登録取消履歴」から対象ラベル・Session ID・取消日時を確認できます。以前ダウンロードした出力ファイルや端末上の記録は自動消去されません。

操作手順、取消条件、通信断・エラー時の確認方法、履歴・コード・出力の扱いは **[実験用Session登録取消の運用ガイド](docs/experiment-session-withdrawal.md)** を参照してください。これは旧Stage 1のデータ削除とは別機能であり、実研究データの完全消去を保証するものではありません。

### P02からの操作練習

実験用4活動の参加者は、P02「活動の案内」から、本番の研究用マップとは独立した操作練習を行います。

- 練習順序は **Scratch-Build → Kit-Build → 統合マップ**。各練習で必要な操作を終えると、次の練習を選べます。
- 途中で前の練習に戻っても、同じ練習画面内のマップ・達成状態は維持されます。
- 3モードすべてを完了するまで、P02の「セッションを開始」は利用できません。
- 練習終了後はP02に戻り、同じタブで再読み込み（F5）しても完了条件と端末登録を引き継いで開始できます。
- **練習用Concept / Linkは学習Sessionの保存Mapや研究イベントに記録しない設計**です。研究データへの非混入を合成APIブラウザーテストと隔離DB検証で確認しています。

練習完了状態はそのタブ内のSessionとアクセスコードに紐付きます。他の端末や別Sessionへ一律に引き継ぐものではありません。画面幅390pxでもKit部品のドラッグ・接続・再接続を操作できるよう検証しています。

## 研究データと出力

### 記録と分析

保存されるマップにはConcept / Link、接続、操作履歴、初期状態、Provenanceを含む情報があります。研究者は履歴再生、Map比較、U/I/P/V手動評価、振り返りメモ等を利用できます。

ブラウザー観測は一時キューに保持され、再接続時に送信されます。送信済み／確認済み／欠損可能性を区別して扱います。**配信報告がないことは、欠損がない証拠ではありません。** 履歴・スナップショットが不足する場合、再生・差分・保存状態を推測で補完しません。

### 出力形式

| 出力 | 主な用途 |
| --- | --- |
| Session生データJSON | Session、Stage、保存Map、イベント、履歴等の確認 |
| 共通／用途別CSV、イベントJSON、ZIP | 絞り込み研究イベントや操作履歴の抽出 |
| 実施単位 `research.json` / `research.csv` | 実施に属するSessionの状態や研究データの照合 |
| `research.xlsx` | **Overview、Events、Map_Operations、Activity_Times、Map_States、Operations、System_Events、Researcher_Events、SB_Analysis、KB_Analysis、Integration_Analysis** の11シート |

実施詳細からは、通常・リハーサル実施の[操作ログ（閲覧用）Excel](docs/readable-operation-workbook.md)も取得できます。リハーサル実施では、Kit-Buildをスキップした参加者の記録も含み、ファイル名に「リハーサル」が入ります。

実施単位の3形式（JSON/CSV/11シートExcel）は、登録取消済みSessionを**通常の出力対象から除外**します。ただしDB上の登録・監査履歴および既に取得済みの出力は保持されます。[登録取消の運用ガイド](docs/experiment-session-withdrawal.md)で範囲を確認してください。

Excelは派生出力であり、既存のJSON/CSVを置き換える原本ではありません。Excelの行・セル・展開サイズ等には上限があり、上限超過時は一部切り捨てではなくエラーになります。[Excel仕様](docs/research-workbook-11-sheets.md)・[イベント出力仕様](docs/research-event-export.md)を参照してください。

## 開発・テスト

### 静的チェックとビルド

ホスト側にNode.js / npmと依存関係がある場合、リポジトリのルートから実行します。

```powershell
npm ci --prefix frontend
npm ci --prefix backend

npm run typecheck --prefix frontend
npm run lint --prefix frontend
npm run build --prefix frontend

npm run typecheck --prefix backend
npm run lint --prefix backend
npm run build --prefix backend
```

Viteの500KB超チャンク警告はビルドの失敗とは異なります。**通常の本番ビルド時には `NODE_ENV=development` を残さないでください**。合成APIのブラウザーテストと、実API・DBテストの意味を区別します。

### ブラウザー受け入れ検証（合成API）

```powershell
npm run test:rehearsal-ui-browser --prefix frontend
npm run test:stage1-analysis-layout-browser --prefix frontend
npm run test:r05-analysis-ui-browser --prefix frontend
```

`test:rehearsal-ui-browser` はP02、3モードの練習、終了/F5/開始、390px操作、既存画面への回帰を検証します。Stage 1 / R05の分析画面テストは合成応答・ブラウザーでの表示検証であり、実DBへの保存検証ではありません。Windowsのブラウザー検証では既存のMicrosoft Edgeを利用します。

既存のスクリーンショットを保護するため、Stage 1分析テストの出力先は一時パスを指定できます。

```powershell
$env:ANALYSIS_SCREENSHOT = Join-Path $env:TEMP "stage1-analysis-check.png"
npm run test:stage1-analysis-layout-browser --prefix frontend
Remove-Item Env:ANALYSIS_SCREENSHOT -ErrorAction SilentlyContinue
```

### 隔離DBと実APIの検証

**既存Compose DBや実研究DBを対象にしないでください。** 専用の合成データPostgreSQLコンテナーと、照合可能な専用manifestを使います。

#### 開発・検証用preview APIでリハーサルを操作する

以下は人工データ専用DBを使う開発・検証専用の手順です。通常のLAN起動や参加者運用では使いません。通常運用は [LANでの模擬利用](#lanでの模擬利用) のとおり、`start-lan.ps1`、通常のCompose DBとAPIを使ってください。各ブロックは別のPowerShellウィンドウで実行し、最初のウィンドウで出力された模擬DB名を次のウィンドウへコピーします。ホストにNode.js・npmを用意し、リポジトリルートで次を一度実行して依存関係をそろえます。

```powershell
npm ci --prefix backend
npm ci --prefix frontend
```

**1. 専用模擬DBを作成・移行するウィンドウ**

```powershell
if (Test-Path Env:DATABASE_URL) { throw 'DATABASE_URL is set; abort' }
$mockName = "stage1_mock_rehearsal_$(Get-Date -Format 'yyyyMMddHHmmss')"
$env:NODE_ENV = 'development'
$env:STAGE1_MOCK_DATA = 'ONLY_SYNTHETIC'
Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
docker info
if ($LASTEXITCODE -ne 0) { throw 'Docker unavailable; stop' }
npm run db:mock --prefix backend -- create --name $mockName --mock-data-only
if ($LASTEXITCODE -ne 0) { throw 'Mock DB creation failed; stop' }
npm run db:mock --prefix backend -- migrate --name $mockName
if ($LASTEXITCODE -ne 0) { throw 'Mock DB migration failed; stop' }
npm run db:mock --prefix backend -- seed --name $mockName
if ($LASTEXITCODE -ne 0) { throw 'Mock DB seed failed; stop' }
npm run build --prefix backend
if ($LASTEXITCODE -ne 0) { throw 'Backend build failed; stop' }
npm run db:mock --prefix backend -- check --name $mockName
if ($LASTEXITCODE -ne 0) { throw 'Mock DB check failed; stop' }
```

模擬DB名は `create` の出力とも照合します。チェック成功後もこの環境を保持してください。

**2. preview APIを起動するウィンドウ**

```powershell
if (Test-Path Env:DATABASE_URL) { throw 'DATABASE_URL is set; abort' }
$mockName = 'stage1_mock_rehearsal_YYYYMMDDHHMMSS' # 1つ目のウィンドウの名前に置き換える
$env:NODE_ENV = 'development'
$env:STAGE1_MOCK_DATA = 'ONLY_SYNTHETIC'
$env:STAGE1_EXPERIMENT_LEARNER_ENABLED = '0'
$env:STAGE1_EXPERIMENT_LEARNER_PREVIEW = '1'
$previewApiPort = 3015 # 使用中なら空きポートへ変更し、Vite側も同じ値にする
$env:PORT = "$previewApiPort"
$env:RESEARCHER_API_TOKEN = 'mock-only-' + [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
Set-Clipboard -Value $env:RESEARCHER_API_TOKEN
npm run db:mock --prefix backend -- serve --name $mockName
```

APIはloopbackだけで待ち受けます。既定例は `127.0.0.1:3015` です。ポートを変えたらVite側の `API_PROXY_TARGET` も合わせます。研究者コードはこのホストのブラウザーだけで使い、参加者端末へ共有しません。ウィンドウを開いたままにします。

**3. 開発画面だけを閉じたLANへ公開するウィンドウ**

```powershell
Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.AddressState -eq 'Preferred' }
$lanIPv4 = '192.168.1.20' # 閉じたLANのホストIPv4に置き換える
$previewApiPort = 3015 # APIウィンドウと同じ値
$vitePort = 5181 # 使用中なら空きポートへ変更し、参加者URLにも使う
$env:API_PROXY_TARGET = "http://127.0.0.1:$previewApiPort"
$participantUrl = "http://${lanIPv4}:$vitePort"
Write-Output "参加者用URL: $participantUrl"
npm run dev --prefix frontend -- --host $lanIPv4 --port $vitePort --strictPort
```

参加者用URLはホストのLAN IPv4とViteの `--port` から作ります。Viteの `/api` は `API_PROXY_TARGET` のloopback APIへ転送され、APIとDBはLANへ公開しません。ポートが使用中なら既存プロセスを止めず、preview APIの `PORT`、`API_PROXY_TARGET`、Viteの `--port`、参加者URLを同じ構成に合わせてください。作業後は画面とAPIを `Ctrl+C` で止め、模擬DB名・manifestを照合して今回作成した環境だけを既存手順で片付けます。研究者用の一時コードもクリップボードから消してください。

PowerShellで新規の隔離環境を準備する例：

```powershell
# DATABASE_URLが設定されたシェルでは実行しない
if (Test-Path Env:DATABASE_URL) { throw "DATABASE_URL is set; abort" }

$mockName = "stage1_mock_readme_$(Get-Date -Format 'yyyyMMddHHmmss')"
$env:NODE_ENV = "development"
$env:STAGE1_MOCK_DATA = "ONLY_SYNTHETIC"
$env:RESEARCH_CHECK_REPORT_PREFIX = "readme-$(Get-Date -Format 'yyyyMMddHHmmss')"

docker info
npm run db:mock --prefix backend -- create --name $mockName --mock-data-only
npm run db:mock --prefix backend -- migrate --name $mockName
npm run db:mock --prefix backend -- seed --name $mockName
npm run build --prefix backend
npm run db:mock --prefix backend -- check --name $mockName
```

`check` は模擬レコードを作成します。各コマンドが成功した場合だけ次へ進んでください。テスト対象は必ず新規作成した専用模擬DBに限定します。

```powershell
$env:RESEARCH_BROWSER_CHECKS = "1"
$env:RESEARCH_SUITE_ONLY = "test:experiment-research"
npm run db:mock --prefix backend -- suite --name $mockName
```

登録取消について、同じ模擬DB環境で `$env:RESEARCH_SUITE_ONLY = "test:experiment-withdrawal-acceptance"` を指定すれば、合成参加者2件の登録→1件取消→コード失効→取消履歴→実施単位JSON/CSV/11シートExcelの整合性を検証できます。専用テストも既存の総合CIに含まれます。

隔離DBテストでは、練習専用ラベルのConcept / Link、保存履歴、研究イベント、JSON/CSV/Excelへの非混入を検証します。研究データの自動削除やリセットは行いません。

```powershell
# テスト後は現在のシェル内の設定を解除
Remove-Item Env:NODE_ENV,Env:STAGE1_MOCK_DATA,Env:RESEARCH_BROWSER_CHECKS,Env:RESEARCH_SUITE_ONLY -ErrorAction SilentlyContinue
```

詳しくは[隔離DBの作成・保護・検証手順](docs/development-event-stream-reset.md)を参照してください。`db:mock reset` は**明示的な確認付き操作**であり、通常の開発・回帰確認では使用しません。

### Issue #75 の受け入れ検証

[Issue #75](https://github.com/kiyo1204/sb-kb-integration/issues/75) / [PR #76](https://github.com/kiyo1204/sb-kb-integration/pull/76) で、390pxの実ドラッグ・接続、3モード完了後のF5/開始、研究データ非混入を検証しました。ローカルの型チェック・Lint・ビルド・ブラウザーテスト、隔離DBテストおよびGitHub Actionsの研究イベント整合性CIが成功しています。これは**合成・隔離環境における受け入れ結果**であり、実研究参加者を使った検証を意味しません。

## 実験用4活動フローの有効化

通常Composeでは、`STAGE1_EXPERIMENT_LEARNER_ENABLED=0`（既定）です。教材管理・実施準備ができても、この状態では実施開始や学習者の活動・Map編集・提出を有効化しません。

**対象DBとバックアップを確認し、必要なmigrationを明示的に適用した後に限り**、`.env` の設定を `STAGE1_EXPERIMENT_LEARNER_ENABLED=1` へ変更し、APIコンテナーを**再作成**します。

```powershell
docker compose up -d --no-deps --force-recreate api
```

`.env` を変更して `docker compose restart api` しただけでは環境設定は更新されません。`STAGE1_EXPERIMENT_LEARNER_PREVIEW=1` は別の隔離開発用経路であり、通常Composeの有効化に使用しません。機能停止時は設定を `0` に戻してAPIを再作成します。既存の保存データや終了済み実施をリセットしません。**この設定は実研究での利用許可を意味しません。**

## LANでの模擬利用

通常実施とリハーサル実施は、同じLAN起動手順と同じComposeのDBを使います。運用時に専用DBやpreview APIを起動する必要はありません。マップ、操作ログ、アンケートは両区分ともDBに保存されます。個別・実施単位の研究用出力と提出マップの比較・画像保存は両区分で利用できます。実施一覧の「実施を選んで研究集計・イベント出力」で対象を明示してください。対象未指定の既存集計にはリハーサルを加えません。登録取消済みの参加者は除きます。

現行方式の学習者はどちらの区分でも `Alt+Shift+K`（タッチ端末では「コマンド入力」）で操作欄を開き、`switch-code` と入力して確認すると、コード入力画面に戻ります。保存済みの進捗と元のコードは有効です。未保存や提出結果が不明なときは画面の案内に従って先に解消してください。研究者が実施詳細で「コード再発行」を行うと、元のコードと利用画面は失効します。詳しくは[実施区分と提出マップの保存](docs/plans/run-parity-map-exports.md)を参照してください。

閉じたLANでの開発・模擬データ確認に限り、Windowsの起動ショートカットを利用できます。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-shortcuts.ps1
```

### 通常LANでリハーサル実施を行う

1. Docker Desktopを起動します。既存の `.env` は保ったまま、クイックスタートの[初回起動とDB移行](#2-初回起動とdb移行)を済ませます。新しいmigrationを含む場合も、API・Webを起動する前にこの手順で適用してください。[実験用4活動フローの有効化](#実験用4活動フローの有効化)に従って学習者フローも有効にします。
2. リポジトリのルートで `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-lan.ps1` を実行し、参加者と同じLANのアダプターを選びます。ショートカットを作成済みなら「研究用学習システム - LAN起動」でも起動できます。参加者の端末には、起動時に表示されたURLを案内します。
3. 研究者コードでログインし、完成登録した教材を選んで実施を作成します。実施区分の既定値は「通常実施」です。練習用には「リハーサル実施」を選びます。作成後の区分変更はできません。新規実施の統合マップは制限時間なしで、学習者が手動で提出します。
4. 実施詳細で参加者を仮名で登録し、発行した利用コードを本人に渡して実施を開始します。参加者は案内されたURLを開き、利用コードで進行します。
5. 参加者はScratch-Buildを提出し、Kit-Buildを開きます。Kit-Build編集中に `Alt+Shift+K` を押し、`skip-kb` と入力して確認すると統合マップへ進めます。未保存の編集がある場合は先に保存するか取り消してください。Kit-Buildの保存済み下書きは保持されます。
6. 統合マップを開き、編集して提出します。終了時は `scripts/stop-lan.ps1` を使います。DBデータは次回起動時も使えます。

LANモードのHTTP通信は**暗号化されません**。利用する場合はプライベートネットワークに限定し、Windowsファイアウォールの対象ポートをローカルサブネットのみに許可してください。ルーターのポート転送やインターネット公開を行わず、API・DBポートを外部公開しないでください。API・DBはloopback限定です。

通常のローカル接続に戻す例：

```powershell
$env:FRONTEND_BIND_ADDRESS = "127.0.0.1"
docker compose up -d --force-recreate frontend
Remove-Item Env:FRONTEND_BIND_ADDRESS -ErrorAction SilentlyContinue
```

詳しい設定や障害対応は現行運用の手順・[Stage 1研究プロトタイプ仕様](docs/stage1-research-prototype.md)を確認してください。

## 安全上の注意と運用制約

- **実研究参加者のデータを入力・取り込まない。** HTTPS、秘密情報管理、バックアップ、復旧、参加者への説明・同意等の運用要件は別途整備が必要です。
- 研究者用Bearerコードは共有資格情報です。研究者別の個別アカウント・細分化した権限管理ではありません。
- 認証コードやパスワードをURL・スクリーンショット・Gitのコミットに残さないでください。
- 旧プロトコル、既存のDB、マップ・操作ログ、Provenance、出力形式を変更・消去せず保持してください。
- `docker compose down -v`、無条件のDBリセット、`git clean -fd`、`git reset --hard` は使わないでください。
- テスト成果物（`.local/`、`docs/*-results.json`、一時画像など）の削除・上書き・コミットは、所有者と用途を確認してから行ってください。

## 関連ドキュメント

- [Stage 1研究プロトタイプの仕様・制約](docs/stage1-research-prototype.md)
- [新5活動フローとアンケート](docs/session-flow-survey.md)
- [研究イベント・検証マトリクス](docs/research-event-test-matrix.md)
- [研究データ辞書](docs/research-data-dictionary.md)
- [研究イベントの保持・再送・ACK](docs/research-event-delivery.md)
- [イベント出力仕様](docs/research-event-export.md)
- [研究イベントの閲覧](docs/research-event-viewer.md)
- [研究データ管理（旧フローの履歴仕様）](docs/research-data-management.md)
- [実験用Sessionの登録取消・履歴・失効の運用ガイド](docs/experiment-session-withdrawal.md)
- [11シート研究Excelの仕様](docs/research-workbook-11-sheets.md)
- [隔離DBの作成・リセット防護](docs/development-event-stream-reset.md)
- [Kit-Build関連の参考資料](docs/kit-build-interaction-references.md)
- [Issue #75の受け入れ検証](https://github.com/kiyo1204/sb-kb-integration/issues/75)

---

このREADMEは、機能の紹介、ローカルでの立ち上げ、研究データ保護、再現可能な検証の入口をまとめたものです。より詳細な動作・移行・運用条件はリンク先の仕様を優先してください。
