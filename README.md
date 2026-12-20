# SB/KB Integration 研究用学習システム

Scratch-Build（SB）、Kit-Build（KB）、統合マップの作成と学習過程の記録・分析を支援する Web アプリです。研究者は教材・実施・参加者を管理し、学習者は割り当てられたコードで活動します。

> [!WARNING]
> 既定の Compose はローカル開発・人工データによる模擬利用向けです。実研究データを入力しないでください。実研究には HTTPS、アクセス制御、バックアップ、倫理・運用手順の別途審査が必要です。

## 目次

- [システム構成](#architecture)
- [初回構築の流れ](#first-steps)
- [Windows の準備](#windows-setup)
- [ソースコードの取得](#source)
- [環境変数の設定](#environment)
- [初回起動と DB 移行](#first-start)
- [更新と再起動](#updates)
- [画面の利用](#using-the-app)
- [LAN での模擬利用](#lan)
- [データ保全](#data-safety)
- [トラブルシューティング](#troubleshooting)
- [開発と検証](#development)
- [関連資料](#references)

<a name="architecture"></a>
## システム構成

| 構成 | 役割 |
| --- | --- |
| ブラウザー | 既定では http://localhost:5173 を開きます |
| frontend | React / Vite。画面を配信し、/api を API に転送します |
| api | Express / Node.js。認証、マップ、実施、研究出力を処理します |
| db | PostgreSQL 17。データを名前付きボリューム `postgres_data` に保存します |
| Docker Compose | 3 サービスのネットワーク、起動順、永続ボリュームを管理します |

```mermaid
flowchart LR
  B[ブラウザー] --> F[frontend / Vite]
  F -->|/api| A[api / Express]
  A --> D[(db / PostgreSQL)]
  D --> V[(postgres_data)]
```

Dockerfile は Node 22 Alpine、Compose は PostgreSQL 17 Alpine を使用します。タグはパッチ版まで固定していません。ホストでの開発には Node 22.12 以上など、依存パッケージの要件を満たすサポート中の LTS を使用してください。Docker だけで起動する場合、ホストへの Node.js・PostgreSQL の個別導入は不要です。

<a name="first-steps"></a>
## 初回構築の流れ

1. [Windows と仮想化の要件](#windows-setup)を確認します。
2. WSL 2 を準備します。
3. Docker Desktop を導入して Engine を確認します。
4. Git を準備します。
5. [ソースコードを取得](#source)します。
6. [環境変数を設定](#environment)します。
7. [イメージをビルドして PostgreSQL を起動](#first-start)します。
8. 一時 API コンテナで DB を移行します。
9. API とフロントエンドを起動します。
10. 必要に応じて開発用初期データを登録します。
11. ブラウザーでローカル画面を開きます。
12. [研究者画面にログイン](#using-the-app)して実施を準備します。次回以降は[更新と再起動](#updates)を参照してください。

<a name="windows-setup"></a>
## Windows の準備

### 事前確認

Windows 11 のバージョンは `winver` で確認します。確認時点の Docker 公式要件は Windows 11 23H2（ビルド 22631）以降の対象エディション、WSL 2.1.5 以上、8 GB RAM、SLAT 対応 64 ビット CPU と仮想化機能です。対応エディション、最新要件、ディスク空き容量は公式ページで確認してください。BIOS/UEFI の仮想化設定や Windows 機能の変更には管理者や組織の許可が必要な場合があります。タスク マネージャーの「パフォーマンス」→「CPU」で仮想化の状態を確認できます。インターネット接続とイメージ保存用の空き容量を確保します。

### WSL 2

WSL 2 は Linux コンテナを動かす基盤です。未導入なら**管理者として起動した PowerShell** で次を実行し、求められたら再起動します。

```powershell
wsl --install
```

導入済みなら通常の PowerShell で状態を確認します。

```powershell
wsl --version
wsl --status
wsl -l -v
```

更新が必要な場合は組織の手順に従って `wsl --update` を実行します。再起動を求められたら保存中の作業を終えて再起動し、再確認します。Docker が使用する WSL の条件は [Docker の Windows 要件](https://docs.docker.com/desktop/setup/install/windows-install/) と [Microsoft の WSL 導入手順](https://learn.microsoft.com/windows/wsl/install) を確認してください。

### Docker Desktop

1. [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/) から CPU に合うインストーラーを取得します。
2. インストーラーを起動し、WSL 2 バックエンドを選択します。全ユーザー向けの導入など、管理者権限を求められる場合があります。
3. Docker Desktop を開き、Linux コンテナの Engine が起動するまで待ちます。
4. 通常の PowerShell で確認します。

```powershell
docker --version
docker compose version
docker version
docker info
```

最初の 2 つは CLI の確認です。`docker version` に Server が表示され、`docker info` が成功すれば Engine に接続できています。必要なら `docker run --rm hello-world` でイメージ取得と実行を確認できます。

> [!NOTE]
> Docker Desktop の利用条件は所属組織で確認してください。[公式ライセンス案内](https://docs.docker.com/subscription-billing/desktop-license/) では教育・個人利用等の条件と、有償契約が必要な利用を区別しています。アクセス拒否時に権限を独断で変更しないでください。

### Git

[Git for Windows](https://git-scm.com/download/win) をインストールし、新しい PowerShell で `git --version` を確認します。非公開リポジトリは GitHub のアクセス権が必要です。認証は Git Credential Manager などの正規の方法で行います。

<a name="source"></a>
## ソースコードの取得

新規取得では、書き込み可能な親ディレクトリで実行します。以下は例です。

```powershell
Set-Location $HOME
git clone https://github.com/kiyo1204/sb-kb-integration.git
if ($LASTEXITCODE -ne 0) { throw '取得に失敗しました' }
Set-Location sb-kb-integration
Get-ChildItem -Name
```

`README.md`、`compose.yaml`、`.env.example`、`frontend`、`backend` がある場所がリポジトリのルートです。以後のコマンドは特記がなければここで実行します。取得済みの場合はそのルートに移動し、`git status` で未コミット変更を確認してください。

<a name="environment"></a>
## 環境変数の設定

`.env.example` は公開可能な設定例、`.env` は Compose が読むローカル設定です。新規作成時だけ次を実行します。既存の `.env` がある場合は上書きせず、管理者に確認してください。

```powershell
if (Test-Path -LiteralPath .env) { throw '.env は既に存在します' }
Copy-Item -LiteralPath .env.example -Destination .env
Get-Item -Force -LiteralPath .env | Select-Object Name
```

名前が `.env.txt` でないことを確認します。エディターで `.env` を開き、DB パスワードと研究者コードを設定します。研究者コードは 32 文字以上の安全なランダム値を使います。新規作成直後の設定例にランダム値を設定するには、次を使用できます。秘密値は画面に表示しません。

```powershell
# 新規にコピーした .env にだけ使用する
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try {
    $bytes = New-Object byte[] 32
    $rng.GetBytes($bytes)
    $dbPassword = ([BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
    $rng.GetBytes($bytes)
    $researcherToken = ([BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
    $settings = [IO.File]::ReadAllText((Join-Path (Get-Location) '.env'))
    $settings = $settings -replace '(?m)^POSTGRES_PASSWORD=.*$', "POSTGRES_PASSWORD=$dbPassword"
    $settings = $settings -replace '(?m)^RESEARCHER_API_TOKEN=.*$', "RESEARCHER_API_TOKEN=$researcherToken"
    [IO.File]::WriteAllText((Join-Path (Get-Location) '.env'), $settings, [Text.UTF8Encoding]::new($false))
} finally {
    $rng.Dispose()
    Remove-Variable bytes,dbPassword,researcherToken,settings -ErrorAction SilentlyContinue
}
```

| 変数 | 用途・設定 |
| --- | --- |
| `POSTGRES_DB` / `POSTGRES_USER` | 必須。開発用 DB 名とユーザー。例の値を変更できます |
| `POSTGRES_PASSWORD` | 必須。URL に安全な英数字等のランダム値。既存 DB のパスワードは設定変更だけでは変わりません |
| `POSTGRES_PORT` | 任意。ホスト側 DB ポート、既定 5432。公開先は 127.0.0.1 |
| `API_PORT` | 任意。ホスト側 API ポート、既定 3000。公開先は 127.0.0.1 |
| `FRONTEND_PORT` | 任意。画面のホスト側ポート、既定 5173 |
| `RESEARCHER_API_TOKEN` | 必須。共有研究者コード。32 文字以上のランダム値を設定 |
| `FRONTEND_BIND_ADDRESS` | 任意。既定 127.0.0.1。通常は変更しません |
| `STAGE1_EXPERIMENT_LEARNER_ENABLED` | 任意。実験用4活動の利用フラグ。既定 0、模擬利用時に明示的に 1 |
| `STAGE1_NULL_INTEGRATION_SECONDS_WRITES` | 任意。既定 0。期限なし設定の書き込み切替。運用設計を確認してから変更 |
| `STAGE1_INTEGRATION_DISPLAY_SETTINGS_WRITES` | 任意。既定 0。統合マップの2条件を選んで実施を作成する場合は、移行済みの分離環境で明示的に 1 |

.env、コード、パスワードを Git、URL、チャット、ログに含めないでください。環境変数変更後は `restart` だけでは反映されません。[更新と再起動](#updates) を参照してください。

<a name="first-start"></a>
## 初回起動と DB 移行

DB はデータを保存する仕組みです。テーブルは参加者やマップなどの行を保存します。**マイグレーション**はテーブルや制約の変更履歴を順に適用する処理です。適用履歴は DB に記録されます。開発用 seed はサンプル教材の登録であり、イメージのビルドは実行環境を作る処理です。

> [!WARNING]
> 以下は新規のローカル開発環境向けです。既存データがある場合は先に [更新手順](#updates) を確認してください。移行に失敗したら後続処理へ進まないでください。

ルートで Docker Desktop を起動後、以下の補助関数を同じ PowerShell に定義します。PowerShell 5.1 では外部コマンドの失敗時に `$LASTEXITCODE` を確認します。

```powershell
function Invoke-CheckedDocker {
    & docker @args
    if ($LASTEXITCODE -ne 0) { throw "Docker コマンド失敗。ここで停止してください" }
}
Invoke-CheckedDocker info
Invoke-CheckedDocker compose config --quiet
Invoke-CheckedDocker compose build api frontend
```

`config --quiet` は設定の構文と必須変数を確認します。設定内容をそのまま出力すると秘密値が表示されるため、通常の `config` 出力を共有しないでください。ビルドが成功したら DB だけを起動します。

```powershell
Invoke-CheckedDocker compose up -d --wait db
Invoke-CheckedDocker compose ps
```

`db` が healthy になってから、**ビルド済みの新しい API イメージ**で移行します。`run --rm` は一時コンテナを終了後に削除し、`--no-deps` は依存サービスを起動しません。

```powershell
Invoke-CheckedDocker compose run --rm --no-deps api npm run db:migrate -- up
```

移行が終了コード 0 で完了したら API と画面を起動します。人工DBで再適用を確認する場合は、APIを起動する前に同じ移行コマンドを実行します。未適用の移行がなければ変更は入りません。

```powershell
Invoke-CheckedDocker compose up -d --wait api frontend
Invoke-CheckedDocker compose ps
```

`db`、`api`、`frontend` が healthy になったら [ローカル画面](http://localhost:5173) を開きます。ポートを変更した場合は `FRONTEND_PORT` を使います。人工教材が必要な開発環境だけで次を実行します。

```powershell
Invoke-CheckedDocker compose exec api npm run db:seed:dev
```

これは開発用のゴールマップと Kit を登録します。実験用教材の完成登録は別途必要です。

<a name="updates"></a>
## 更新と再起動

### データを保持して起動・停止

変更がない通常利用では `docker compose up -d --wait` で起動し、`docker compose ps` で状態を確認します。既存の停止コンテナをそのまま起動する場合は `docker compose start`、一時停止には `docker compose stop` を使います。`restart` は同じ設定のコンテナを再起動します。`down` はコンテナとネットワークを取り除き、名前付き DB ボリュームは保持します。`build` はイメージを作成し、起動は行いません。

> [!CAUTION]
> `docker compose down -v` は DB ボリュームを削除します。通常の停止・更新には使わないでください。

### コード更新時

1. 現在の `git status` と `git log -1 --oneline` を確認します。変更がある場合は更新前に所有者と調整します。
2. 対象 DB と稼働サービスを確認し、権限を持つ担当者がバックアップと分離環境での復元可能性を確認します。
3. 利用者に停止を案内し、`docker compose stop frontend api` で旧 API を停止します。自動提出処理が停止し、他の API インスタンスが残っていないことを確認します。
4. `git fetch` で取得し、変更内容と対象ブランチを確認します。クリーンな作業ツリーで更新方針に従って新版を取得します。未コミット変更を破棄しないでください。
5. `docker compose build api frontend`、`docker compose up -d --wait db`、`docker compose run --rm --no-deps api npm run db:migrate -- up` の順に、各終了コードを確認します。上記の `Invoke-CheckedDocker` を使うと失敗時に停止できます。
6. 移行成功後に `docker compose up -d --wait api frontend`、`docker compose ps` を実行し、画面と対象実施の状態を確認します。

この版では `1791370000000_add_integration_display_settings` が実施に2列を追加します。既存実施の設定は両方 `NULL` のままです。API のヘルスチェックは DB 接続を確認するため、移行コマンドの完了と起動後の実施詳細も確認してください。

移行失敗時は API を再開せず、移行履歴とバックアップを担当者が調査します。明示設定付きの実施が保存された DB では、この移行の down が実行を拒否します。書き込みを止める場合は、互換 API を稼働させたまま表示設定フラグを 0 に戻し、API を再作成します。既存の明示条件はそのまま使われます。復元が必要な場合は分離環境でバックアップを確認し、対象と差分を調べてから復旧を判断します。期限なし設定への切替時も、旧 API と自動提出処理が停止したことを確認してください。

<a name="using-the-app"></a>
## 画面の利用

1. ローカル画面で研究者用コードを入力します。学習者用コードは参加者ごとに発行される別の資格です。
2. 教材を作成し、ゴールマップと Kit を準備して教材を完成登録します。
3. 実施を作成し、通常実施またはリハーサル実施を選択します。参加者を仮名で登録し、発行した利用コードを本人だけに渡します。
4. 実験用4活動を模擬利用する場合は、移行後に `STAGE1_EXPERIMENT_LEARNER_ENABLED=1` を設定し、`docker compose up -d --no-deps --force-recreate api` で API を再作成します。初期値 0 では実験用の開始・編集・提出を利用できません。
5. 研究者が開始を確定し、学習者は動画・授業確認、SB、KB、統合マップの順に進みます。練習画面では各モードの課題を完了して開始します。リハーサルでは未開始の場合に限り、操作練習を省略できます。操作コードは Alt + Shift + K で開き、全端末で、既存ヘッダーなどの「⋯」（操作メニュー）からも呼び出せます。人工 preview 内でも通常実施の練習省略は利用できません。詳細は [操作コマンドの利用手順](docs/learner-commands.md) を参照してください。新規の期限なし実施（`manual_only`）は学習者が最終提出します。既存の期限付き実施（`timed`）は元の期限で自動提出します。

Stage 1 の新規セッションの5活動（`STAGE1_5`）にはアンケートがあります。旧 `STAGE1_4`、`STAGE1_6` の記録も保持します。実験用 `SBKB_INTEGRATION_V1` は上記4活動で、現行仕様ではアンケート回答 CSV は利用できません。リハーサルでは KB スキップが可能で、保存済み下書きを保持し正式提出には数えません。

### 統合マップの実験条件

人工データで2条件を確認するときは、DB 移行後に `STAGE1_INTEGRATION_DISPLAY_SETTINGS_WRITES=1` を設定して API を再作成します。通常実施、リハーサル実施のどちらでも、実施作成画面で2項目を独立に選べます。

| キット表示方式 | ノード色分け | 学習者の統合編集 |
| --- | --- | --- |
| KBマップとキットを切り替え（`kb_and_kit`） | すべて同じ色で表示する（`uniform`） | KB参照とキット一覧を切り替え。全ノード通常色。新規作成時の既定値 |
| KBマップとキットを切り替え（`kb_and_kit`） | KB由来のノードを色分けする（`by_origin`） | KB参照とキット一覧を切り替え。KB由来を含む概念を色分け |
| キットのみ（`kit_only`） | すべて同じ色で表示する（`uniform`） | キット一覧を表示。全ノード通常色 |
| キットのみ（`kit_only`） | KB由来のノードを色分けする（`by_origin`） | キット一覧を表示。KB由来を含む概念を色分け |

設定は実施作成時に固定され、実施詳細で確認できます。後から登録した参加者にも適用されます。既存実施は両方 `NULL` で、従来の KB 参照と通常色を維持します。リハーサルで KB をスキップした場合は、切り替え条件でも KB を参照できない理由が表示され、キットで統合を続けられます。練習と研究者の提出済みマップ閲覧は従来どおりです。

### 研究データの確認と出力

実施詳細から保存マップ・履歴・提出状態を確認し、対象実施を選択して研究 JSON、CSV、Excel を取得できます。個別 JSON の `experiment`、実施単位 JSON の `run`、研究 Excel の `Overview` 末尾2行に割当条件が入ります。既存実施は JSON で `null`、Excel で `legacy_unset` と表示されます。割当条件は実際に KB 参照を開いたことを表す値ではありません。研究 Excel は11シート、マップ状態 CSV は18列です。閲覧用操作ログ Excel は別出力です。

通常実施とリハーサル実施は同じアプリと DB を使います。リハーサルでも参加者・実施の研究用出力と提出マップ比較を利用できます。集計・イベント出力で実施別の確認が必要な場合は対象実施を明示して選びます。対象を指定しない既定集計からはリハーサルを除外し、登録取消済み参加者は研究出力の対象外です。詳細は [研究データ辞書](docs/research-data-dictionary.md)、[実施仕様](docs/experiment-runs-r06-r07.md)、[通常・リハーサルの共通化設計](docs/plans/run-parity-map-exports.md) を参照してください。

登録取消は条件を満たす参加者のアクセスを失効させ、監査履歴を残します。未使用実施の完全削除は初期状態で無効で、独立した発行者認証と運用設定が必要です。詳しくは [登録取消](docs/experiment-session-withdrawal.md)、[完全削除の操作](docs/unused-experiment-run-deletion-ui-guide.md)、[運用設計](docs/unused-experiment-run-deletion-operations.md) を参照してください。

<a name="lan"></a>
## LAN での模擬利用

閉じたプライベート LAN で人工データを使う場合に限ります。ホストと参加者を同じネットワークに接続し、`Get-NetIPAddress -AddressFamily IPv4` で Wi-Fi または Ethernet のアドレスを確認します。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-lan.ps1
```

表示されたアダプターを選び、参加者用 URL を案内します。スクリプトは画面だけを LAN に公開し、API と DB はループバックに限定します。Windows ファイアウォールは組織の規則に従い、必要な場合だけプライベートネットワークのローカルサブネットから画面 TCP ポートを許可します。ルーターでポート転送しないでください。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\stop-lan.ps1
```

HTTP の通信は暗号化されません。研究者コードを参加者に渡さず、使用後は停止します。ローカルに戻す場合は LAN 起動中のシステムを停止し、通常の Compose で再作成してください。

学習者がアクセスコードを切り替えるには、`Alt+Shift+K` またはタッチ端末の「コマンド入力」を開き、`switch-code` を実行します。編集途中の入力、保存や提出の未確定状態を解消してから切り替えてください。保存済みデータと元の利用コードは保持されます。研究者によるコードの再発行では旧コードと端末が失効します。

<a name="data-safety"></a>
## データ保全

名前付きボリュームはコンテナ停止後も残ります。別の Compose プロジェクト名やフォルダーでは別ボリュームが使われる場合があります。Docker Desktop の初期化・アンインストールやボリューム削除でデータを失う可能性があります。

重要な変更前、実験開始前後、定期的な時点で、権限を持つ担当者がバックアップを安全な場所に保存し、分離環境で復元を確認してください。[PostgreSQL のバックアップと復元](https://www.postgresql.org/docs/17/backup.html) を参照してください。実データを外部サービスに送らず、出力ファイルにもアクセス制限を設けます。PC の時計を同期し、時刻異常時は提出・期限処理の状態を確認してください。実験中の更新を避け、適用版と設定を記録します。

<a name="troubleshooting"></a>
## トラブルシューティング

| 症状 | 確認・対処 |
| --- | --- |
| docker / git が認識されない | インストールと PATH を確認し、新しい PowerShell でバージョンを確認 |
| Desktop が起動しない / Engine 接続不可 | Desktop の画面、`docker version`、`docker info` を確認 |
| Docker API アクセス拒否 | 組織の権限と [Docker の権限要件](https://docs.docker.com/desktop/setup/install/windows-permission-requirements/) を管理者と確認 |
| WSL 2 が使えない / 仮想化無効 | `wsl --status`、`wsl --version`、CPU 仮想化を確認。必要な変更は管理者へ |
| clone できない | URL、通信、GitHub の権限と認証を確認 |
| .env がない / 必須変数エラー | ルートと拡張子、`.env.example` からの作成、トークンの長さを確認 |
| DB unhealthy / 接続失敗 | `docker compose ps`、対象プロジェクトと DB 設定を確認。既存 DB のパスワード変更に注意 |
| 5432 / 3000 / 5173 が使用中 | 他のサービスの所有者を確認し、必要なら対応するホスト側ポートを変更して再作成 |
| 移行失敗 | 後続起動を停止。新版 API のビルド、DB 状態と移行履歴を確認 |
| API が起動しない / 画面が開かない | `docker compose ps`、ローカル URL、ポートと研究者コード設定を確認 |
| 研究者ログイン不可 | 設定したコードと API 再作成の有無を確認。コードを共有しない |
| 学習者画面が無効 | 実験フラグ、API の再作成、対象参加者と実施開始状態を確認 |
| LAN から接続不可 | 同一 LAN、選択した IPv4、画面ポート、ファイアウォールの許可範囲を確認 |
| .env 変更が反映されない | 対象サービスを `up --force-recreate` で再作成 |
| 停止後にデータが見えない | Compose プロジェクトとボリューム名を確認。削除や初期化を行わず管理者に相談 |
| 完了・期限処理がおかしい | PC とコンテナの時刻、対象実施の期限設定、API の稼働状態を確認 |
| 完了操作で 409（`session_stage_completion_clock_regressed`） | 操作を止め、入力と画面を保持します。担当者がホスト・DB の時刻と UTC を確認し、安定後に同じ完了操作を再試行します。復旧のために端末データや DB を消去しないでください。[時計と復旧の手順](docs/research-clock-operations.md) を参照 |

ログを共有する前に認証情報、参加者情報、研究データを除いてください。

<a name="development"></a>
## 開発と検証

ホストで開発・テストをする場合は Node.js と npm を用意し、ルートで lockfile に従って依存関係を準備します。ホストで API を動かす場合の DB は必ず分離した人工 DB に限定してください。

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

フロントエンドの開発サーバーは `npm run dev --prefix frontend`、バックエンドは `npm run dev --prefix backend` です。API には明示的な DB 接続と研究者コードが必要です。通常の導入では Compose を使用してください。

ブラウザー回帰は既存の Playwright 設定を使用します。合成 API の表示検査と DB を使う検査を区別してください。

```powershell
npm run test:rehearsal-ui-browser --prefix frontend
npm run test:learner-layout-browser --prefix frontend
npm run test:experiment-run-list-browser --prefix frontend
npm run test:typography-readability-phase-two-browser --prefix frontend
```

隔離 DB と API の検証には [模擬 DB の安全手順](docs/development-event-stream-reset.md) を参照してください。`db:mock` の安全確認を通した新規人工 DB だけを使用します。削除・パスキー・削除画面の専用回帰も既存スクリプトにあります。GitHub Actions は [.github/workflows/stage1-prototype.yml](.github/workflows/stage1-prototype.yml) で回帰を実行します。

マイグレーションは `backend/migrations/` に追加し、既存の適用済みファイルを変更しません。専用 DB ロールを使う削除基盤の適用にはクラスター管理者の確認が必要です。1 クラスター 1 DB の制約と保守時間帯は [運用設計](docs/unused-experiment-run-deletion-operations.md) を確認してください。

<a name="references"></a>
## 関連資料

- [研究プロトタイプの仕様](docs/stage1-research-prototype.md)
- [新5活動と旧フロー](docs/session-flow-survey.md)
- [実施管理](docs/experiment-runs-r06-r07.md)
- [研究データ辞書](docs/research-data-dictionary.md)
- [研究イベント検証](docs/research-event-test-matrix.md) · [配信と ACK](docs/research-event-delivery.md)
- [イベント出力](docs/research-event-export.md) · [イベント閲覧](docs/research-event-viewer.md)
- [11シート研究 Excel](docs/research-workbook-11-sheets.md) · [閲覧用操作ログ](docs/readable-operation-workbook.md)
- [登録取消](docs/experiment-session-withdrawal.md) · [完全削除の運用](docs/unused-experiment-run-deletion-operations.md)
- [隔離 DB](docs/development-event-stream-reset.md) · [Kit-Build 参考資料](docs/kit-build-interaction-references.md)
- [Issue #75 の受け入れ検証](https://github.com/kiyo1204/sb-kb-integration/issues/75)

<details>
<summary>公式の導入・運用資料</summary>

- [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/) · [Docker Compose](https://docs.docker.com/compose/) · [利用条件](https://docs.docker.com/subscription-billing/desktop-license/)
- [Microsoft WSL](https://learn.microsoft.com/windows/wsl/install) · [WSL コマンド](https://learn.microsoft.com/windows/wsl/basic-commands)
- [Git for Windows](https://git-scm.com/download/win) · [GitHub の認証](https://docs.github.com/en/get-started/git-basics/about-remote-repositories)
- [Node.js リリース](https://nodejs.org/en/about/previous-releases) · [PostgreSQL](https://www.postgresql.org/docs/17/)
- [node-pg-migrate](https://salsita.github.io/node-pg-migrate/)

</details>

<details>
<summary>開発者向けの隔離 preview・模擬 DB 手順</summary>

#### 開発・検証用preview APIでリハーサルを操作する

以下は人工データ専用DBを使う開発・検証専用の手順です。通常のLAN起動や参加者運用では使いません。通常運用は [LANでの模擬利用](#lan) のとおり、`start-lan.ps1`、通常のCompose DBとAPIを使ってください。各ブロックは別のPowerShellウィンドウで実行し、最初のウィンドウで出力された模擬DB名を次のウィンドウへコピーします。ホストにNode.js・npmを用意し、リポジトリルートで次を一度実行して依存関係をそろえます。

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


</details>
