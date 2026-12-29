# dsh-freecode

涓€涓?DeepSeek鈥?Harness (DSH) 鎻掍欢锛氳嚜鍔ㄥ彂鐜板凡鐧诲綍鐨?**freecode Desktop** 瀹㈡埛绔紝璇诲彇璐﹀彿涓庡厤璐规ā鍨嬶紝鎶婂畠浠敞鍐屼负 DSH 妯″瀷鎻愪緵鍟?`freecode`锛屽苟閫氳繃鏈満缃戝叧鎶婃帹鐞嗚姹傝浆鍙戠粰 Desktop 鐨勬湰鍦版帹鐞嗘湇鍔°€?
> **瀹炴祴缁撹锛?026-12-29锛?*锛歠reecode 鐨勭洿杩炴帹鐞嗘帴鍙?`/api/workspace/inference/v1/messages` 鐜板湪浼氭嫆缁濇墍鏈夐潪妗岄潰瀹㈡埛绔紝杩斿洖 `403 desktop_client_required`锛?Open the latest Freecode Desktop app and sign in to continue."锛夆€斺€斿嵆浣跨敤璁惧鐮佹垨娴忚鍣?PKCE 鎹㈠埌鍚堟硶 DPoP token銆佸甫涓婃満鍣ㄦ寚绾逛笌寮曟搸椋庢牸璇锋眰澶翠篃涓€鏍枫€?*鎺ㄧ悊蹇呴』缁忚繃瀹樻柟 Freecode Desktop銆?* 鍏嶈垂璐﹀彿/妯″瀷鍒楄〃鎺ュ彛浠嶅彲鏃犲ご璁块棶銆?
## 宸ヤ綔鏂瑰紡

```
DSH Client 鎻掍欢 (client.js)                DSH Host 鎻掍欢 (index.js)
鈹屸攢鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹?  fetch     鈹屸攢鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹?鈹?璁剧疆 鈫?Freecode 鍗＄墖      鈹傗攢鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈻垛攤 /freecode/ui/status, sync, desktop/launch    鈹?鈹?[鍚姩 Freecode Desktop]   鈹傗梹鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹?璇诲彇 Desktop 鐨?opencode.json:               鈹?鈹斺攢鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹?            鈹?  relayOrigin / relayKey / account / models  鈹?                                          鈹?                                            鈹?Freecode Desktop锛堝凡鐧诲綍锛?                鈹?鏈湴缃戝叧 127.0.0.1:17890                     鈹?  engine 閰嶇疆:                             鈹?  POST /v1/messages                         鈹?  ~/.freecode/native/desktop/config/      鈹?    + x-freecode-conversation / engine-     鈹?  opencode/opencode.json                  鈹?      session / engine-prompt / account-    鈹?  relayOrigin http://127.0.0.1:<port>     鈹?      turn / ember-turn-id, opencode UA     鈹?  relayKey   <闅忔満瀵嗛挜>                    鈹?  鈫?杞彂 Desktop relayOrigin/v1/messages     鈹?                                          鈹?                                            鈹?                                          鈹?ctx.piAiProviders.register('freecode', 鈥?   鈹?                                          鈹斺攢鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹?```

1. **鍙戠幇 Desktop**锛欻ost 鎻掍欢璇诲彇姝ｅ湪杩愯鐨?Freecode Desktop 鍐欏嚭鐨?`opencode.json`锛屼粠涓彇 `relayOrigin`銆乣relayKey`銆乣account` 鍜?`models`锛坄free`銆乣muse-ember`锛屽甫涓婁笅鏂?杈撳嚭/杈撳叆妯℃€佷俊鎭級锛屽苟鍚?relay 鍙戜竴涓甫 key 鐨勮交閲忔帰娴嬬‘璁ゅ瓨娲汇€?2. **娉ㄥ唽妯″瀷**锛氳皟鐢?`ctx.piAiProviders.register('freecode', { api: 'anthropic-messages', baseURL: 'http://127.0.0.1:17890', apiKeyEnv: 'FREECODE_LOCAL_KEY', models })`銆傛ā鍨嬬珛鍒诲嚭鐜板湪 DSH 妯″瀷閫夋嫨鍣ㄧ殑 `Freecode` 鎻愪緵鍟嗕笅锛涙彃浠舵瘡 4 绉掕疆璇?Desktop 鐘舵€侊紝Desktop 鐧诲綍/妯″瀷鍙樺寲/閫€鍑烘椂鑷姩 `replace()` 鎴栨挙鍥炪€?3. **杞彂鎺ㄧ悊**锛欴SH 鐨?pi-ai 閫傞厤鍣ㄦ妸 Anthropic Messages 璇锋眰鍙戝埌鏈満缃戝叧锛涚綉鍏虫牎楠屾湰鍦?key 鍚庯紝缁欒姹傚姞涓?Desktop 寮曟搸鍚屾璇锋眰澶达紙`ses_freecode_chat_<32hex>` 浼氳瘽銆乣x-freecode-conversation-created-at`銆乣<ms>:msg_<uuid>` 鐨?`x-freecode-engine-prompt`銆乣x-freecode-account-turn`銆乵use-ember 鐨?`x-freecode-ember-turn-id`銆乣user-agent: opencode/...`锛夛紝杞彂鍒?`relayOrigin/v1/messages`锛孲SE 鍘熸牱娴佸洖銆?4. **鍚姩 Desktop**锛氭病妫€娴嬪埌 Desktop 鏃讹紝鍗＄墖涓婄偣 **鍚姩 Freecode Desktop** 浼氬惎鍔ㄦ湰鏈?`freecode.exe`锛堟竻鐞?`ELECTRON_RUN_AS_NODE` 绛夌户鎵跨幆澧冨彉閲忥級锛涚敤鎴峰湪 Desktop 绐楀彛鐐?Sign in 瀹屾垚娴忚鍣ㄧ櫥褰曞悗锛屾彃浠惰嚜鍔ㄨ繛鎺ュ苟娣诲姞妯″瀷銆?
鍏嶈垂鏃犲ご鐧诲綍锛堣澶囩爜 / PKCE + DPoP锛変粛淇濈暀鍦?`lib/` 涓?`scripts/poc.mjs` 涓紝鐢ㄤ簬璇诲彇璐﹀彿銆乣/funded-models`銆佽皟璇曞崗璁紱浣嗙敤瀹冭皟鐢ㄦ帹鐞嗘帴鍙ｇ洰鍓嶄細琚湇鍔＄浠?`desktop_client_required` 鎷掔粷锛屽洜姝や笉浣滀负涓昏矾寰勩€?
## 瀹夎鍒?DSH

杩愯鐜锛欴SH `0.4.0-rc.1`锛圖esktop profile锛夈€?
1. 瀹夎骞剁櫥褰曞畼鏂?**Freecode Desktop**锛坄https://freecode.sh/download`锛夈€?2. 鍦?DSH 鐨?**鎻掍欢** 椤甸€夋嫨 **娣诲姞鎻掍欢 / Add plugin**锛屾妸鏈湴鐩綍 `D:\榛樿浠诲姟\dsh-freecode` 浣滀负鎻掍欢鍖呮坊鍔犮€?3. 鎵撳紑 **璁剧疆 鈫?Freecode**锛?   - 鑻?Freecode Desktop 宸茶繍琛屼笖宸茬櫥褰曪細鍗＄墖鏄剧ず銆屽凡杩炴帴 Freecode Desktop锛氳处鍙峰悕銆嶏紝骞跺垪鍑鸿嚜鍔ㄦ坊鍔犵殑妯″瀷銆?   - 鍚﹀垯鐐?**鍚姩 Freecode Desktop**锛屽湪妗岄潰绔獥鍙ｇ偣 Sign in 鐧诲綍锛涘崱鐗囦細鑷姩鍙樹负宸茶繛鎺ャ€?4. 鍥炲埌妯″瀷閫夋嫨鍣紝閫夋嫨鎻愪緵鍟?`Freecode` 涓嬬殑 `free` / `muse-ember` 鍗冲彲銆?
### Host 閰嶇疆椤癸紙`config`锛?
| 瀛楁 | 榛樿 | 璇存槑 |
|---|---|---|
| `gatewayPort` | `17890` | 鎻掍欢鏈湴缃戝叧绔彛锛圖SH 鎻愪緵鍟嗘寚鍚戝畠锛?|
| `gatewayHost` | `127.0.0.1` | 浠呭洖鐜?|
| `displayName` | `Freecode` | 閫夋嫨鍣ㄩ噷鐨勬彁渚涘晢鍚嶇О |
| `providerId` | `freecode` | 璺敱閿?|
| `desktopConfigPath` | 鑷姩鍙戠幇 | 瑕嗙洊 Desktop 鐨?`opencode.json` 璺緞锛涜嚜鍔ㄥ€欓€夛細`$FREECODE_HOME/config/...`銆乣~/.freecode/native/desktop/config/opencode/opencode.json`銆乣%APPDATA%/freecode-desktop/config/...` |
| `desktopHome` | 鏃?| 鍚姩 Desktop 鏃朵紶鐨?`FREECODE_HOME`锛堥殧绂诲畨瑁呯洰褰曟椂鐢級锛屼篃浼氬姞鍏ラ厤缃€欓€夎矾寰?|
| `desktopExe` | 鑷姩鏌ユ壘 | Freecode Desktop 鍙墽琛屾枃浠惰矾寰勶紱榛樿鏌?`%LOCALAPPDATA%\Programs\freecode\freecode.exe`銆乣%LOCALAPPDATA%\freecode\freecode.exe`銆乣%ProgramFiles%\freecode\freecode.exe` |
| `desktopArgs` | `["--no-sandbox","--disable-gpu"]` | 鍚姩 Desktop 鐨勫弬鏁帮紙鏈満浠?Administrator 杩愯鏃舵棤 sandbox 鎵嶄笉宕╋級 |
| `desktopPollMs` | `4000` | 杞 Desktop 鐘舵€佺殑闂撮殧 |
| `desktopProbeMs` | `2500` | relay 鎺㈡祴缁撴灉缂撳瓨鏃堕棿 |
| `headlessFallback` | `true` | Desktop 涓嶅彲鐢ㄦ椂鏄惁閫€鍥炴棤澶?DPoP 鐩磋繛锛堝綋鍓嶄細琚笂娓?403 鎷掔粷锛?|
| `contextWindow` / `maxTokens` / `input` | `200000` / `32768` / `["text"]` | Desktop 閰嶇疆鏈粰鍑虹殑妯″瀷瀛楁鐨勫厹搴曞€?|

鏈湴缃戝叧璁块棶瀵嗛挜锛氭瘡娆℃彃浠跺惎鍔ㄩ殢鏈虹敓鎴愬苟鍐欏叆 DSH 鍑嵁寮曠敤 `FREECODE_LOCAL_KEY`锛涙棤澶寸櫥褰曡褰曞瓨鍦?`dsh-freecode/account`銆?
## 瀹炴祴楠岃瘉

- `node --test`锛?*18 椤瑰叏閮ㄩ€氳繃**锛圖PoP銆佺櫥褰曠姸鎬佹満銆佺綉鍏炽€丠ost 鎻掍欢鎺ョ嚎銆丏esktop relay 瑙ｆ瀽涓庡叏閾捐矾 mock锛夈€?- 鐪熷疄 Desktop 瀹炴祴锛堣剼鏈?`freecode-research/live-plugin-test.mjs`锛夛細
  - 鐢ㄦ彃浠?`apply()` 璇诲彇鏈満姝ｅ湪杩愯鐨?Freecode Desktop 閰嶇疆锛宍status` 杩斿洖 `desktop.connected=true`銆佽处鍙?`姣涙槑娆?<maominghuan0@gmail.com>`锛屾敞鍐岀殑鎻愪緵鍟嗗寘鍚?`free`銆乣muse-ember`锛坄input: [text,image]`銆乣contextWindow: 200000`銆乣maxTokens: 32768`锛夈€?  - 閫氳繃鎻掍欢缃戝叧 `POST /v1/messages`锛坢odel `free`锛宻tream锛夋敹鍒扮湡瀹?SSE锛歚message_start` 鈫?`content_block_delta` 脳3 鈫?`message_stop`锛屾鏂囥€?*1+1 绛変簬 2銆?*銆嶃€?- 鐪熷疄鐩磋繛 API 瀵圭収锛氳澶囩爜 token銆丳KCE token銆佸甫 `x-freecode-surface: desktop`銆乣x-freecode-desktop-funded-catalog`銆乣x-freecode-machine-identity`(strong)銆佸紩鎿庨鏍?conversation/account-turn/engine-prompt 澶淬€佸埛鏂板悗鐨?token锛屽叏閮ㄨ繑鍥?`403 desktop_client_required`銆傚洜姝ゆ闈㈢鏄繀闇€鐨勩€?
## 寮€鍙?/ PoC

```bash
node --test                                  # 18 涓祴璇?node scripts/poc.mjs login                   # 鏃犲ご璁惧鐮佺櫥褰曪紙璐﹀彿/妯″瀷鍙敤锛屾帹鐞嗕細琚?403锛?node scripts/poc.mjs status
node scripts/poc.mjs infer --model free "鈥?  # 棰勬湡 403 desktop_client_required
```

鏂囦欢缁撴瀯锛?
- `lib/desktop-relay.mjs` 鈥?Desktop 閰嶇疆鍙戠幇銆乺elay 鎺㈡祴銆佸紩鎿庤姹傚ご鐢熸垚銆丏esktop 鍙墽琛屾枃浠舵煡鎵俱€?- `lib/dpop.mjs` 鈥?ES256 DPoP 瀵嗛挜涓庤瘉鏄?JWT銆?- `lib/freecode-client.mjs` 鈥?鏃犲ご瀹㈡埛绔細璁惧鐮?PKCE/鍒锋柊銆乬et-session銆乫unded-models銆乮nference銆?- `lib/login-manager.mjs` 鈥?鏃犲ご鐧诲綍鐘舵€佹満銆?- `lib/gateway.mjs` 鈥?鏈湴 Anthropic Messages 缃戝叧锛坄/v1/messages`銆乣/v1/models`銆丼SE 閫忎紶锛夈€?- `lib/machine-identity.mjs` 鈥?澶嶅埢 Desktop 鐨?`x-freecode-machine-identity` 鎸囩汗澶淬€?- `index.js` / `client.js` 鈥?Host / Client 鎻掍欢銆?- `test/` 鈥?18 涓祴璇曪紱`test-support/mock-freecode.mjs` 涓哄甫 DPoP 鏍￠獙鐨?freecode mock銆?
## 鍥炴粴涓庢竻鐞?
- 鎻掍欢椤靛仠鐢?绉婚櫎 `dsh-freecode`锛涙垨浠?profile `cordis.patch.yml` 鍒犻櫎瀵瑰簲鏉＄洰銆?- 娓呴櫎鏈湴鍑嵁锛歚$DSH_HOME/.credentials.yaml` 涓垹闄?`FREECODE_LOCAL_KEY` 涓?`dsh-freecode/account`銆?- 鑻ョ敤鏈粨搴撶殑娴嬭瘯鐢?Desktop锛坄freecode-research/desktop-app` + `FREECODE_HOME=freecode-research/fc-home`锛夛細閫€鍑?`freecode.exe`锛屽垹闄よ繖涓や釜鐩綍銆?- 鍒犻櫎椤圭洰鐩綍 `D:\榛樿浠诲姟\dsh-freecode`銆?
## 璇存槑

- 鎻掍欢涓嶆帴瑙?freecode 瀵嗙爜锛涚櫥褰曞彂鐢熷湪瀹樻柟 Desktop 鐨勬祻瑙堝櫒鎺堟潈娴佺▼閲屻€?- 鎺ㄧ悊璇锋眰濮嬬粓缁忔湰鏈哄洖鐜綉鍏充笌 Desktop 鑷甫 relay锛涢搴︺€佸彲鐢ㄦā鍨嬬敱 freecode 璐﹀彿鍐冲畾銆?- freecode 鐨勬帴鍙ｄ笌闂ㄦ鍙兘鍙樺寲锛堟湰娆￠棬妲涘嵆涓烘湇鍔＄鏂板姞锛夛紱濡傛灉鏈潵鐩磋繛 API 閲嶆柊瀵圭敤鎴锋€佸紑鏀撅紝鍙湪 `index.js` 鐨?`forwardInference` 涓妸 `headlessFallback` 浣滀负涓昏矾寰勫惎鐢ㄣ€?