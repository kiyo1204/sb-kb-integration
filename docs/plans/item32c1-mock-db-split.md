# 項目32C-1 人工DB回帰の分割候補

## 基準と目的

基準main bb96e5344a1702e80e86d0ebd5b0e5275f956900 / tree 6a394d8c6e8097bce9ac74c2a481ecc2620bb76b。32B候補の2ファイルを独立clone C:/workspace/sbkb-development-ci-32c1（codex/ci-mock-db-split-32c1）に複製。原本C:/workspace/sbkb-development-ci-32bは維持。提出結果150件専用ジョブをそのまま保持。既存mock-dbの19分37秒を短縮する候補設計。正式実行・マージ・DBスキーマ・研究イベント・テスト本体への変更なし。

## 設計と採用判断

- 方式C（連続62/8）を第一候補とし、group-aは1〜62、group-bは63〜70。1番はseed後の全DB不変条件。31番は先行イベントを横断するためgroup-a内の順序を維持。62（preview learner）は自身のAPI終了後に境界。63（enabled）と67（research）は同じ実装を異なる環境変数で呼ぶ。seed Kit、自己作成fixture、既存データ列挙、前提ID、イベント件数を別DBで実証するまでは正式採用判定を保留。61/9のphase境界、63/7、非連続62/8、61/2/7を比較。非連続案はmain予測では速いが過去最大と依存境界の複雑性が悪化。3分割は準備増。61/9は保守的代替。
- research-event-suite-plan.ts に元の定義を一元化。group/phase/API lifetime/test/ブラウザー条件を保持。RESEARCH_SUITE_GROUP=all（未指定はall）、group-a、group-b。70=62+8、元のlocal browser条件で72・browserなし52、RESEARCH_SUITE_ONLYによる従来の局所実行（allのみ）を保持。splitではRESEARCH_BROWSER_CHECKS=1、RESEARCH_SUITE_SKIP_SYNTHETIC_BROWSER=1を強制し、漏れ・未知・空・重複を拒否。CIでテスト名フィルタ禁止。新規登録は該当phaseのgroup割当と件数assertを同一変更で更新する。テストスクリプトへの修正0件。
- run-research-event-suite.ts は単一planに従って実行。先行phaseのAPI停止→次phase起動、既存6共有API開始、preview専用起動、自己起動の境界を保持。試行した名前・終了コード・時間を既存suite-results配列で保存し、予定順序/件数/全exit0を成功条件にする。テスト失敗・API異常終了で非ゼロ。APIの子自身のlistenログを待ってからhealthを確認し、他プロセスのhealthを誤受理しない。SIGINT/SIGTERMで所有しているactive child/APIを停止する試行とfinally。実際のプロセスtree破棄は32C-2で確認。
- mock-db.ts の既存ガード、ランダムパスワード、nonce/DB内マーカー/システム識別、127.0.0.1割付ポート、safety/seed/migrate、reset保護を維持。groupのみresearch-suite-mock-target.tsで名前/環境/所有ID/匿名volume/bridge networkの識別を追加。group-a/bの新規準備は別名・別nonce・別レポートprefix。各job固有のDB名前 stage1_mock_research_a_<12hex> / _b_<12hex>。network名はDB名+_net、所有labelとnonce。ループバックのみDB port公開、全く別の専用bridge、別API port、独立runner。また既存allでは新ネットワーク処理は走らない。
- 分割環境に既存DATABASE_URLや外部API先・remote Docker設定を持ち込ませない。Viteの未捕捉通信はlocalhost:1へ、実API検査の個別proxy/routeを保全。Windows同一ホストは必ず別checkout、別build/cache/tmp/profile、別prepare名、同じDocker daemon内でも専用bridge/volume。両方のenv/manifest/DB実体で分離を照合。別runnerはVM自体も分離。
- prepareはリソース作成前にownerマーカーを専用.local/mock-resetへ排他的に書く。network作成直後かつrun前にcontainer-attempt記録。cleanupはlocal Docker、グループ・名前・nonce・ID・image・bindなし・匿名volume・network所属を確認後にだけID指定削除。削除前にvolume識別を証跡として保存。通常manifest未生成でも所有情報とattempt・Docker labelが揃えば回収可能。割当試行後にコンテナが消失しvolume識別不能なら、所有済み空networkを回収し非ゼロ。別のcontainerが所属するnetworkや不整合のmanifestには削除操作しない。残存volume検出も失敗。異常終了を隠さない。強制runner終了でfinally/alwaysが動かない場合はVM破棄または記録照合の個別復旧を要する。実環境の検証は次工程。
- CIではmock-db-regressions（group-a、従来30分）とmock-db-secondary-regressions（group-b、新規20分）を用意。従来のtypecheck/Lint/build、migrate/safety/seed、旧stream check、duration modesを両専用DBで保持。これらは70項目外の意図的な初期化・安全性再確認。70項目に重複0。group-bにはevent-scaleが無いためscale成果物はgroup-aが生成。公開は従来の集約summaryのみ。scope別report prefix/固有artifact名、suiteのChromium一時パスは短いmktemp＋EXIT片付け、always cleanup。旧mock-research-event-checks名称はAへ保持。既存集約名・9必須全成功・既存時間制限を維持。
- 32C-1における静的検証は元の72名順序と分割70件、模擬起動、型検査（対象4ファイル、既存TypeScriptによるnoEmit）、所有検証スタブ、不正入力/模擬子exit・集約論理と実Bash、YAML＆Bash構文、差分。実Docker、ブラウザー、DB、CI起動、全回帰、高負荷buildは実施しない。詳細は別途成果物参照。

## 登録と復旧

新テスト追加はphaseの明示group、browser条件、必要なAPI mode、親子・DB前提を記録。重複名・未割当・件数変更を自動検出し承認された件数に更新。DB外の合成回帰は既存適切な専用job。新規groupを増やす場合needs/env/成功条件も同時変更。28/30/31合流時、最新確定ソースで再解析。既存branch protectionは変更しない。

候補不成立時、元のallコマンドと32B単独cloneに戻って検証する。32BのCI・計画書は原本保持。正式反映前は候補差分の該当部だけを復元する手順で対応し、既存ブランチ・履歴を変更しない。正式なcommit/revert/push等は別承認。詳細な実測手順と停止条件は32C-2計画書に記録。

## 32C-2 ローカル実測と最終候補

- 28E正式main `ffaaa851f8f71303c51a7c3c0de0ed3156130e21` へ32B・32C-1候補を統合し、文字サイズ・関係語配置のCI定義を維持した。31正式main `1809b6f65f1d8a848f13b436c98a9acdc2788539` の追加8ファイルとの直接重複は0件。独立した31基準候補でも同じCI・実行器差分を確認した。
- WSL Ubuntu・Node22.24.0で62件、8件を別々の新規人工DBに実行し70/70成功。B→Aの順序、重複0、欠落0、結果と実行順の一致、DB・匿名volume・network・port・API子プロセスの片付けを確認した。group指定なしallもWSL・Windowsそれぞれ70/70成功。
- 代替61/9は検証用コピーの割当のみを変更し、A61/61・B9/9の独立回帰で同様に70/70成功。Local WSLの工程合計は一括32分36秒、62/8はA18分57秒・B20分47秒、61/9はA12分57秒・B21分33秒。最長ジョブを優先して62/8を採用する。両案の実行時間合計は計測ごとの負荷変動を含む。
- 新規Bの20分上限は維持する。WSLでのB工程合計は47秒超過した一方、28E/31の既存正式CI親区間と各群の追加準備12秒の仮定から推定した最長は12分14秒/11分40秒。ローカル環境と正式CIの結果を区別し、正式CIの上限内完走を公開前に確認する。
- 提出結果はWindows・Ubuntuコンテナでそれぞれ150/150（SB40・KB41・統合69）。全ケースの順序が一致し、実際の作成/更新時刻だけを除く結果データも一致。Linuxで提出結果を除いた合成ブラウザー7工程を単独完走。テスト本体や研究データの保存・出力仕様は変更しない。
- Windows標準Node24.15の初回Bは子プロセス0xC0000409で中断し、専用資源回収を確認。Node22では70件一括完走し再発しなかったが原因は未確定。Linux host-networkコンテナではDocker Desktop公開ループバックに到達できず、WSLに切り替えて成功。実システム設定は変更していない。
- 共有API開始後の意図的な子失敗は終了1と部分結果1件で伝播し、専用API/DB/volume/networkを回収できた。集約9回帰全成功だけを受理する585論理条件・代表68実Bashは成功。既存時間制限、研究イベントと出力の検査条件を保全した。
- 正式CI起動・公開は別承認。最新mainと候補ツリーの再照合、10ジョブ全成功、Bの20分制限内完走を確認してから正式マージ判断する。並列の同時枠が少ない場合は準備重複により全体時間が増える。実測と予測、ローカル制約は32C-2の検証成果物に記録した。

- Windows Node22.24.0でも62/62・8/8をB→Aで独立完走し、一括70件との順序・件数・研究サマリー照合に成功した。一括44分21秒、A24分36秒・B23分19秒。最長を19分46秒短縮し、工程時間合計は47分55秒となった。Bは20分上限を3分19秒超過したため、正式CIでの確認を採用条件とする。
- 提出結果150件から分離した合成ブラウザー7工程はWindows14分43秒・Ubuntu11分53秒で全件成功。提出結果専用はWindows12分25秒・Ubuntu10分35秒。合成旧一括のローカル比較はこれらの実測工程と単一の準備から算出した推計であり、正式旧CIの実績も別途照合した。32C-2のUbuntu検証では28E由来の文字サイズ28件・関係語配置計算・配置ブラウザー11件も成功した。
- 独立検証環境のChromium起動失敗と成果物出力先の既存ディレクトリ衝突を注入し、各終了1、観測された残存子プロセス0、一時資源回収、既存出力先の保全を確認した。本候補に故障注入用変更は含まない。
