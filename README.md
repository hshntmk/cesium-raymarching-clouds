# cesium-raymarching-clouds

CesiumJS の後処理（PostProcessStage）でレイマーチングして体積雲を描くサンプルです。富士山の周りに雲の層を置き、上空、雲の下、雲の中のどこから見ても立体的に見えるようにしています。

CesiumJS 標準の `CloudCollection` はビルボードで雲を描くので、雲の中を飛んだり真上から見下ろしたりすると板であることがわかります。このサンプルは、視線ごとに雲の層の中を進んで密度と光を足し合わせる方式で、その制約をなくしています。

ブラウザで動いているものを https://hshntmk.github.io/cesium-raymarching-clouds/ で見られます。手法ごとのデモは https://hshntmk.github.io/cesium-raymarching-clouds/demos/ にあります。

## 動かし方

`index.html` 1枚で動きます。CesiumJS 1.148.0 は jsDelivr から読み込みます。ビルドもインストールも不要ですが、ローカルサーバーから開く必要があります。

```bash
python3 -m http.server 5173
```

ブラウザで http://localhost:5173 を開きます。WebGL2 が使えるブラウザが必要です。

左上のパネルで、日付と時刻（日本時間）、低層・中層・上層それぞれの雲量、低層の雲の形と雲底と厚さ、濃さ、風、品質を変えられます。「実際の天気」にチェックを入れると、選んだ日時の気象データで雲を描きます。「ざらつきを抑える」のチェックで TAA のオンとオフを、「雲の影」のチェックで地面に落ちる影のオンとオフを切り替えられます。

## 設定

`index.html` の先頭近くにある定数を書き換えます。

| 名前 | 内容 |
|---|---|
| `ION_TOKEN` | Cesium ion のアクセストークン。空のままだと CesiumJS のビルドに入っている既定トークンを使い、画面下に警告が出ます。地形（Cesium World Terrain）と背景の航空写真はどちらも ion から読むので、継続して使う場合は自分のトークンを入れてください。 |
| `ORIGIN` | 雲の層の基準点（経度・緯度）。初期値は富士山 `{ lon: 138.7274, lat: 35.3606 }`。変えたら、`viewer.camera.setView` の初期視点も合わせて変えます。 |
| `QUALITY` | 品質ごとの解像度とサンプル数。`low` は 1/4 解像度・64 ステップ、`mid` は 1/2 解像度・96 ステップ、`high` は等倍・128 ステップです。 |

太陽の位置は、パネルで選んだ日付と時刻から計算します。日付の初期値は開いた日です。

## 実際の天気

「実際の天気」にチェックを入れると、[Open-Meteo](https://open-meteo.com/) の API から気象庁の MSM モデルの値を読み、雲量、雲底、風をそのデータで決めます。読めるのは、API の制限で 92 日前から 2 日先までです。

雲量は、富士山を中心にした 400km 四方に約 33km 間隔で取った 13×13 点で、点ごとに低層・中層・上層の値を読みます。これをテクスチャにして、雲の場所に合わせて補間して使うので、晴れている所と曇っている所が分かれて見えます。格子の外では、端の値を引き伸ばさず、離れるほど格子全体の平均に近づけて、60km 離れたところで平均にそろえます。雲量（空を覆う割合）は、雲の密度の式の雲量とは一致しません。そこで、式の雲量を変えながら真上を見て雲がある割合を数えた表を作り、それで変換しています。

雲底も点ごとに決めます。地上の気温と露点の差から持ち上げ凝結高度を見積もり（差 1℃ につき 125m）、その点の標高に足します。標高は、周りの8点と重み付きで平均してならしてから使います。中心の点は富士山頂に当たるので、ならさないと周りの雲底まで持ち上がるためです。山の上では雲が地形の上にでき、平野や海の上では低くなります。

風は富士山の1点で、850・500・300 hPa の値を低層・中層・上層の風にしています。巻雲の筋は上層の風の向きに沿わせます。

データは1時間ごとなので、間の時刻は前後の値から直線で補間します。値がまだない時刻は、手で決めた値で描きます。データで決まるスライダーは、チェックを入れているあいだは動かせず、富士山の上の値を表示します。

Open-Meteo のデータは CC BY 4.0 で提供されているので、使っているあいだは画面下に出典を出しています。Open-Meteo の無料の API は非商用に限られます。また、格子の1点を API の呼び出し1回と数えるので、日付を切り替えるたびに約 170 回分を使います（無料の API の上限は、1時間に 5,000 回などです）。

## しくみ

後処理は、雲 → 地面の影 → TAA → 履歴へコピー → 画面に合成、の5段構成です。

雲は高さの違う3つの層に分けています。

| 層 | 高さ（初期値） | 雲の種類 | 描き方 |
|---|---|---|---|
| 低層 | 1,500〜3,300 m | 層雲〜積雲 | 厚みのある球殻をレイマーチ |
| 中層 | 4,500〜5,700 m | 高積雲 | 厚みのある球殻をレイマーチ（低層の半分のステップ数） |
| 上層 | 9,000 m | 巻雲 | 厚みのない球面。交点で1回だけノイズを読む |

低層の雲底と厚さはパネルで変えられます。中層と上層の高さは固定ですが、低層の上端が近づくと、重ならないように上へずらします。

雲の段では、視線が通る層を手前から順に処理して重ねます。低層と中層は、層（地球の丸みに沿った球殻）を通る区間を、最大 90km まで進みます。各点の密度は、JS で起動時に作る 64³ の Perlin-Worley ノイズから決めます。このノイズは 4096×64 のテクスチャに、スライスを横一列に並べて入れています。スライスの端をまたいで読むところは、ハードウェアの補間がスライスの外にはみ出さないよう、反対側の端の画素と手で補間しています。光は、太陽方向に数歩進んだ先の雲の厚さから決めます。散乱は前方と後方の2方向を混ぜ、多重散乱は近似で入れています。遠くの雲は霞むように薄めています。高いところほど空気が薄いので、霞み始める距離は低層 45km、中層 70km、上層 150km と、層ごとに変えています。

TAA（Temporal Anti-Aliasing）は、前のフレームまでの結果を混ぜて、1フレームでは足りないサンプルを時間方向で補う手法です。このサンプルで TAA を使うのは、ざらつきを減らすためです。リアルタイムで動かすには視線あたりのサンプル数を減らす必要があります。そのまま減らすと等高線のような縞が出るので、調べる位置を画素ごとにずらしています。縞は消えますが、そのかわり1フレームの絵がざらつきます。「ざらつきを抑える」のチェックを外すと、この状態を確認できます。

雲の段では、毎フレーム、レイマーチの開始位置とサブピクセルの位置をずらします。開始位置のずれには、起動時に void-and-cluster 法（Ulichney 1993）で作る 64×64 のブルーノイズを画面に敷き詰めて使い、フレームごとに黄金比ずつ全体をずらしています。サブピクセルのずれには Halton 列を使っています。

TAA の段では、まず前フレームの結果を今のカメラから見た位置に読み直します（再投影）。距離には、雲の層に入って少し奥までのおおよその値を使い、前フレームから風で雲が流れた分も補正します。それを 90% の重みで今フレームと混ぜるので、だいたい直近10フレーム分のサンプルが平均されます。カメラが動くと読み直しがずれて残像になるので、前フレームの値は今フレームの周囲 3×3 画素の範囲に収めています。

地面の影の段では、深度から地面の位置を求め、そこから太陽に向かって低層を 16 歩、中層を 8 歩で進み、雲の厚さを足し合わせます。巻雲の影は、交点での濃さから薄く付けます。その透過率で、合成のときに地面の色を暗くします。影の中にも空からの光は届くので、いちばん暗いところでも元の明るさの 35% は残します。太陽が低いときは影を弱めます。密度は雲の段と同じ関数で計算しますが、細部の侵食は省いているので、影の輪郭は雲よりやわらかくなります。風で雲が流れると、影も一緒に動きます。

地面の明るさも時刻に合わせて変えています。地形は法線付きで読み込んでいるので、Cesium のライティングで斜面ごとに太陽の当たり方が変わります。法線がないと、Cesium はカメラが地面に近いときに太陽による明暗を付けないので、地面は一日中同じ明るさになります。光の色は雲と同じ式で太陽の高さから決め、昼は白、朝夕はオレンジ、夜は暗い青にしています。太陽が当たらない面にも、空からの光として、光の色の 35% の明るさを残しています。

Cesium に合わせて手を入れた点が3つあります。

- 深度：Cesium は対数深度を使います。後処理には `LOG_DEPTH` が定義されるので、`czm_log2FarDepthFromNearPlusOne` を使って深度を距離に戻しています。これで雲と地形の前後関係を判定しています。
- 精度：地球中心の座標は値が 600 万 m を超えるので、float32 では 0.5 m 刻みでしか表せません。そこで基準点を原点にした ENU 座標で計算しています。カメラの位置と高度は JS 側の倍精度で求めて渡します。球との交点も、桁落ちしない式で求めています。
- 履歴：Cesium は後処理の出力テクスチャを毎フレームクリアし、条件が同じステージ同士で使い回します。そこで履歴用のステージだけ `_clearColor` を `undefined` にして、専用でクリアされないテクスチャにしています。

## 使っている手法と出典

各手法の元の文献と、このサンプルでどう使っているかです。係数などは見た目に合わせて調整しているので、文献の値とは一致しません。

### 雲の形

雲の形を作る大部分は、Horizon Zero Dawn の雲の手法 [1] に沿っています。ノイズは Perlin-Worley ノイズで、Perlin ノイズ [2] の上に、反転した Worley ノイズ [3] の fbm を重ねて、モコモコした塊にしています。Perlin ノイズは改良版 [2] の形で、補間に5次の曲線を使い、勾配は12方向から選びます。どちらのノイズも周期的に作り、64³ のテクスチャに入れてタイル状に繰り返します。Perlin ノイズは格子の点で値が 0 になるので、周期 4・8・16 を重ねるときは段ごとに位置をずらし、格子の点がそろって碁盤目に見えないようにしています。雲の形は、向きと大きさを変えて読んだ2枚を平均します。2枚の周期がそろわないので、同じ形の雲や隙間が一定の間隔で並ぶことはありません。縁を削る細かいノイズは、雲の形の値で読む位置をずらして、規則的な並びを崩しています。

密度は次の順に決めます。まず広い範囲で雲の出やすさ（天気図に相当）を出します。次に、高さによって形を変えて、下は平ら、上は丸くします。そのうえで雲量に応じて、`remap` で薄いところを削ります。最後に細かいノイズで縁を侵食します。

低層の雲の形は、[1] の雲の種類の考え方にならい、高さ方向の形を変えて描き分けています。積雲は層の上のほうまで盛り上がり、層雲は層の下のほうに平たく広がります。パネルの「低層の形」で全体の傾向を決め、天気図のノイズで場所ごとに少しずつずらしています。

中層の高積雲は、低層と同じ手順を、小さめの塊（横 4.5km、縦 3km 周期のノイズ）と薄い層で行ったものです。上層の巻雲は、東西に引き伸ばしたノイズで、風の向きにほぼまっすぐな筋にしています。筋の間隔が一定にならないよう、周期の違う2枚のノイズを重ねています。巻雲の光は、氷の粒が前方へ強く散乱することを、位相関数の非対称度を大きく（g = 0.8）して表しています。巻雲と高積雲の描き方は、文献によらない簡易的なものです。

### 光の計算

視線方向の明るさは、Frostbite の手法 [4] にならい、サンプル間隔の中で透過率が下がる分を解析的に積分して足していきます（`L += T * lum * (1.0 - tr)`）。サンプル間隔を変えても、明るさが変わりにくくなります。

太陽光の減衰は Beer-Lambert の法則で計算しています。多重散乱は Oz の近似 [5] を使い、減衰と寄与をそれぞれ半分にしながら3回足して、厚い雲の内側が暗くなりすぎないようにしています。雲の縁の内側を少し暗くするのは、[1] のパウダー効果を弱めにかけたものです。

散乱の向きは Henyey-Greenstein の位相関数 [6] で表します。前方散乱（太陽側の縁が光る）と後方散乱の2つのローブを混ぜる形は、[7] によるものです。

遠くの雲を霞ませる処理、レイマーチのサンプルを2乗の間隔で並べる処理、地面の影の明るさの決め方は、文献によらない簡易的なものです。

### TAA とノイズ

TAA で前フレームの値を今フレームの周囲 3×3 画素の最小値と最大値の範囲に収める方法は、[8] によるものです。サブピクセルのずれには Halton 列 [9]（基数 2 と 3）を使っています。

画素ごとのずれに使うブルーノイズは、void-and-cluster 法 [10] で作ります。フレームごとに黄金比を足してずらす方法は、[11] で紹介されているものです。

### 幾何計算

雲の層は、基準点で楕円体に接する球で近似しています。半径には、子午線曲率半径と卯酉線曲率半径の幾何平均を使っています。視線と球の交点は、2次方程式の解の公式をそのまま使うと桁落ちするので、[12] にある形で求めています。float32 で比べると、解の公式のままでは交点までの距離が数 m ずれ、カメラが雲より上にいて視線が球に接する向きに近いときは数百 m ずれます。[12] の形では、ほとんどの向きで cm 単位に収まります。

### 文献

1. Andrew Schneider, Nathan Vos. "The Real-time Volumetric Cloudscapes of Horizon: Zero Dawn". SIGGRAPH 2015, Advances in Real-Time Rendering in Games. https://advances.realtimerendering.com/s2015/The%20Real-time%20Volumetric%20Cloudscapes%20of%20Horizon%20-%20Zero%20Dawn%20-%20ARTR.pdf
2. Ken Perlin. "Improving Noise". ACM Transactions on Graphics 21(3), 681–682, 2002（SIGGRAPH 2002）. https://doi.org/10.1145/566654.566636
3. Steven Worley. "A Cellular Texture Basis Function". SIGGRAPH 1996, 291–294. https://doi.org/10.1145/237170.237267
4. Sébastien Hillaire. "Towards Unified and Physically-Based Volumetric Lighting in Frostbite". SIGGRAPH 2015, Advances in Real-Time Rendering in Games. スライドの題は "Physically Based and Unified Volumetric Rendering in Frostbite"。https://advances.realtimerendering.com/s2015/index.html
5. Magnus Wrenninge, Chris Kulla, Viktor Lundqvist. "Oz: The Great and Volumetric". SIGGRAPH 2013 Talks. https://fpsunflower.github.io/ckulla/data/oz_volumes.pdf
6. L. G. Henyey, J. L. Greenstein. "Diffuse radiation in the Galaxy". The Astrophysical Journal 93, 70–83, 1941. https://doi.org/10.1086/144246
7. Sébastien Hillaire. "Physically Based Sky, Atmosphere and Cloud Rendering in Frostbite". SIGGRAPH 2016, Physically Based Shading in Theory and Practice. https://media.contentapi.ea.com/content/dam/eacom/frostbite/files/s2016_pbs_frostbite_sky_clouds.pdf
8. Brian Karis. "High-Quality Temporal Supersampling". SIGGRAPH 2014, Advances in Real-Time Rendering in Games. https://advances.realtimerendering.com/s2014/index.html
9. J. H. Halton. "On the efficiency of certain quasi-random sequences of points in evaluating multi-dimensional integrals". Numerische Mathematik 2, 84–90, 1960. https://doi.org/10.1007/BF01386213
10. Robert Ulichney. "The void-and-cluster method for dither array generation". Proc. SPIE 1913, 332–343, 1993. https://doi.org/10.1117/12.152707
11. Alan Wolfe. "Animating Noise For Integration Over Time". 2017. https://blog.demofox.org/2017/10/31/animating-noise-for-integration-over-time/
12. W. H. Press ほか. "Numerical Recipes". 5.6 節 "Quadratic and Cubic Equations". https://numerical.recipes/

## 手法ごとのデモ

`demos/` に、上の手法を1つずつ切り替えて効果を確かめるページを置いています。https://hshntmk.github.io/cesium-raymarching-clouds/demos/ で開けます。手元で動かすときは、サーバーを起動したまま http://localhost:5173/demos/ を開きます。

デモでは Cesium を使わず、WebGL2 で平らな地面の上に雲の層を置いて描いています。ノイズの作り方と、密度や光の計算は `index.html` と同じです。

| ページ | 切り替えられるもの |
|---|---|
| [`noise.html`](https://hshntmk.github.io/cesium-raymarching-clouds/demos/noise.html) | Perlin、Worley、Perlin-Worley、細部用 Worley の断面 |
| [`density.html`](https://hshntmk.github.io/cesium-raymarching-clouds/demos/density.html) | 天気図、高さによる形、雲量で削る処理、細部の侵食、低層の形（層雲〜積雲） |
| [`layers.html`](https://hshntmk.github.io/cesium-raymarching-clouds/demos/layers.html) | 低層・中層・上層それぞれの表示と雲量、低層の形、視点の高さ（地上、低層の上、中層の上）、遠くの霞 |
| [`lighting.html`](https://hshntmk.github.io/cesium-raymarching-clouds/demos/lighting.html) | 位相関数（等方、HG 1つ、2つのローブ）、多重散乱の近似、パウダー効果、空からの光 |
| [`integration.html`](https://hshntmk.github.io/cesium-raymarching-clouds/demos/integration.html) | 明るさをそのまま足す方法と、区間ごとに積分する方法（左右に並べて表示） |
| [`shadow.html`](https://hshntmk.github.io/cesium-raymarching-clouds/demos/shadow.html) | 地面の影、影の計算に細部を入れるか、影の中の明るさ、影のステップ数 |
| [`sampling.html`](https://hshntmk.github.io/cesium-raymarching-clouds/demos/sampling.html) | サンプルの並べ方、画素ごとのずらし（なし、ホワイトノイズ、ブルーノイズ）、フレームごとのずらし |
| [`taa.html`](https://hshntmk.github.io/cesium-raymarching-clouds/demos/taa.html) | 履歴、再投影、風の分の補正、3×3 の制限、サブピクセルのずらし、履歴の重み |
| [`precision.html`](https://hshntmk.github.io/cesium-raymarching-clouds/demos/precision.html) | 交点と高度を float32 で求めたときの誤差のグラフ |

`precision.html` は GPU で計算せず、JavaScript の `Math.fround` で float32 の演算を1つずつ再現しています。そのため GPU の値とは少し違います。

## 制限

- 履歴用ステージの `_clearColor` は非公開のプロパティです。CesiumJS を更新すると TAA が動かなくなる可能性があります。そのときは、チェックを外せば TAA なしで描画できます。
- 雲の層は `ORIGIN` に接する球として計算しています。基準点から数百 km 離れると、地形の高さとのずれが大きくなります。
- TAA の再投影には、雲までのおおよその距離を使っています。雲の中を高速で移動すると、ぼやけが少し残ります。急に視点を変えた直後も、数フレームはざらつきが見えます。
- 地面の影は、Cesium の地形の陰影に掛け合わせているだけです。影の中の明るさ（35%）は固定で、空の明るさや雲量では変わりません。影は雲と同じ解像度（品質「中」なら 1/2）で計算するので、山の稜線のように手前と奥で距離が大きく変わるところでは、影の境目が少しにじみます。
- 巻雲は厚みのない面として描くので、横から見ても厚みは出ません。また、巻雲が下の層の雲に落とす影は計算していません。
- 低層の雲の光の計算では、上にある中層の雲の影は、太陽方向に数歩進んだ範囲に入ったときしか考えていません。中層が厚く広がっていても、低層の雲は明るいままになることがあります。
- 実際の天気で使うのは MSM の予報値で、観測値ではありません。雲の厚さと低層の雲の形は、実際の天気でも手で決めた値のままです。風は1点の値なので、場所による風の違いは出ません。雲底が場所ごとに違う分だけ低層を調べる高さの範囲が広がるので、同じ品質でも雲の細部はやや粗くなります。雲底は海面からの高さで見積もっていますが、雲の層の高さは楕円体高なので、日本付近ではおよそ 40m 低く置かれます。
- 空の色は Cesium の大気とは連動していません。雲の陰になる部分や霞の色は、太陽の高さから近い色を計算しています。
