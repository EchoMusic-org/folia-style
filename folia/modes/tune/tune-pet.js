// 调谐桌宠小动作调度：移植自 folia-major src/components/visualizer/tune/pet.ts
// 音乐之间小角色的小动作：伸懒腰、打哈欠、看书、纸飞机……按权重带冷却抽取；歌词关键字还会带来对应道具
// （雨→雨伞，猫→撸猫）。本文件不点名任何角色：表是数据，没有偏好行的角色走默认值，新角色无需改这里。
// 做什么长什么样由 tricks.js（姿势）、props.js（手持物）、effects.js（放进场景里的字符）负责。
// 优先级（runtime 依据情绪传入 busy/standing）：音乐自己的动作（跳、挥手、指）> 关键字道具 > 闲置小动作 > 随拍点头踏步。
// 只有放得进停留点剩余时间才开始，音乐接管或停留点不再允许时经收尾段（EDGE）提前结束。
(function () {
  'use strict'

  var TRICKS = {
    stretch: { need: 'feet', seconds: [2.4, 3.4], cooldown: 40, weight: 1, calm: true },
    yawn: { need: 'head', seconds: [2, 2.8], cooldown: 45, weight: 1, calm: true },
    swingLegs: { need: 'free', seconds: [5, 8], cooldown: 50, weight: 1, calm: true },
    lookAround: { need: 'head', seconds: [3, 5], cooldown: 25, weight: 1.2, calm: true },
    scratch: { need: 'free', seconds: [2, 3], cooldown: 30, weight: 1 },
    rubEyes: { need: 'free', seconds: [1.8, 2.6], cooldown: 40, weight: 0.8 },
    doze: { need: 'head', seconds: [5, 8], cooldown: 60, weight: 0.8, calm: true },
    read: { need: 'free', seconds: [6, 9], cooldown: 50, weight: 1, calm: true },
    drink: { need: 'free', seconds: [4, 6], cooldown: 40, weight: 1, calm: true },
    hum: { need: 'head', seconds: [4, 6], cooldown: 30, weight: 1 },
    bubbles: { need: 'head', seconds: [4, 6], cooldown: 35, weight: 0.8 },
    yoyo: { need: 'feet', seconds: [4, 6], cooldown: 40, weight: 0.8 },
    juggle: { need: 'feet', seconds: [4, 6], cooldown: 40, weight: 0.8 },
    paperPlane: { need: 'feet', seconds: [4.5, 5.2], cooldown: 50, weight: 0.8 },
    butterfly: { need: 'feet', seconds: [5, 7], cooldown: 50, weight: 0.8 },
    kickStone: { need: 'feet', seconds: [3, 3.6], cooldown: 35, weight: 0.8 },
    tinker: { need: 'feet', seconds: [3, 4.5], cooldown: 40, weight: 0.9 },
    spin: { need: 'feet', seconds: [1.6, 2.4], cooldown: 30, weight: 0.7 },
    umbrella: { need: 'free', seconds: [5, 7], cooldown: 60, weight: 0, calm: true },
    stargaze: { need: 'head', seconds: [4, 6], cooldown: 60, weight: 0, calm: true },
    smellFlower: { need: 'free', seconds: [3, 4], cooldown: 60, weight: 0, calm: true },
    petCat: { need: 'free', seconds: [5, 7], cooldown: 60, weight: 0 },
    catchSnow: { need: 'free', seconds: [4, 6], cooldown: 60, weight: 0 },
    moonGaze: { need: 'head', seconds: [4, 6], cooldown: 60, weight: 0, calm: true },
    kite: { need: 'feet', seconds: [6, 8], cooldown: 60, weight: 0 },
    heartHands: { need: 'free', seconds: [2.5, 3.5], cooldown: 60, weight: 0 },
    sunglasses: { need: 'head', seconds: [4, 6], cooldown: 60, weight: 0, calm: true },
    birdOnHead: { need: 'head', seconds: [5, 7], cooldown: 60, weight: 0 },
    fireflies: { need: 'head', seconds: [5, 7], cooldown: 60, weight: 0 },
    fish: { need: 'free', seconds: [3.5, 4.5], cooldown: 60, weight: 0 },
    waveBye: { need: 'free', seconds: [2.5, 3.5], cooldown: 60, weight: 0 }
  }

  var TRICK_IDS = Object.keys(TRICKS)

  /**
   * 按角色 id 的可选闲置小动作权重倍率（本文件不列角色清单）。没有偏好行的角色（含新角色）用表权重；
   * 在这里给了权重的「仅关键字」小动作也会对该角色按权重闲置出现。
   */
  var PREFERENCES = {
    claude: { read: 3, scratch: 3 },
    chatgpt: { paperPlane: 3 },
    deepseek: { bubbles: 3 },
    gemini: { spin: 3, stargaze: 2 },
    folia: { hum: 3 },
    original: { kickStone: 3, yoyo: 3 }
  }

  /**
   * 歌词关键字与带来的小动作（简繁中文、日文、英文、越南文、印尼文）。汉字词在句内任意位置命中，
   * 但排除 `except` 里的常用词（时光不是光，脑海不是海，七月不是月）；其余词按整词匹配（忽略大小写，
   * 紧邻汉字也算边界，如「跟你说goodbye」）。假名只用于较长词：日语连写，短词常跨词尾误中
   * （そうみたい 里的 うみ、いつかぜったい 里的 かぜ、ねころんで 里的 ねこ、ほしい 里的 ほし）。
   * 同样排除的还有越南语单独 "sao" / "vì sao"（为什么）与印尼语单独 "bulan"（月份）、马来语 "dadah"。
   */
  var KEYWORDS = [
    { trick: 'umbrella', words: ['雨', 'rain', 'raining', 'rainy', 'mưa', 'hujan'] },
    {
      trick: 'stargaze',
      words: ['星', 'star', 'stars', 'starry', 'ngôi sao', 'những vì sao', 'bầu trời sao', 'bintang'],
      except: ['星期', '明星', '歌星', '球星', '影星', '火星文']
    },
    {
      trick: 'smellFlower',
      words: ['花', 'flower', 'flowers', 'blossom', 'hoa', 'bunga'],
      except: ['花了', '花钱', '花錢', '花费', '花費', '花时间', '花時間', '花心', '花样', '花樣', '天花板', '花火', '烟花', '煙花', '火花', '花光']
    },
    { trick: 'petCat', words: ['猫', '貓', 'cat', 'cats', 'kitty', 'mèo', 'kucing'] },
    { trick: 'catchSnow', words: ['雪', 'snow', 'snowflake', 'tuyết', 'salju'] },
    {
      trick: 'moonGaze',
      words: ['月', 'moon', 'moonlight', 'trăng', 'rembulan', 'sinar bulan', 'cahaya bulan', 'terang bulan', 'bulan purnama'],
      except: [
        '岁月', '歲月', '月曜', '个月', '個月', '月份', '每月', '毎月', '今月', '先月', '来月', '年月', '正月', 'ヶ月', 'か月', '月日',
        '一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月', '0月', '1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月'
      ]
    },
    {
      trick: 'kite',
      words: ['风', '風', 'wind', 'gió', 'angin'],
      except: ['风格', '風格', '作风', '作風', '风险', '風險', '风光', '風光', '风景', '風景', '风度', '風度', '风俗', '風俗', '風呂', '風邪', '风邪']
    },
    {
      trick: 'heartHands',
      words: ['爱', '愛', '心', '好き', 'love', 'heart', 'yêu', 'cinta'],
      except: ['小心', '中心', '点心', '點心', '心理', '核心', '重心', '伤心', '傷心', '担心', '擔心', '心碎', '死心', '关心', '關心', '心痛', '灰心']
    },
    { trick: 'sunglasses', words: ['太阳', '太陽', '阳光', '陽光', 'sun', 'sunshine', 'mặt trời', 'matahari'] },
    { trick: 'birdOnHead', words: ['鸟', '鳥', 'bird', 'birds', 'chim', 'burung'] },
    { trick: 'doze', words: ['梦', '夢', 'ゆめ', 'dream', 'dreams', 'dreaming', 'mơ', 'mimpi'] },
    { trick: 'yawn', words: ['夜', 'night', 'midnight', 'đêm', 'malam'] },
    { trick: 'drink', words: ['茶', '咖啡', 'コーヒー', 'coffee', 'tea', 'trà', 'cà phê', 'kopi', 'teh'] },
    {
      trick: 'read',
      words: ['书', '書', 'book', 'books', 'sách', 'buku'],
      except: ['書く', '書い', '書か', '書き', '書け', '書こ', '秘书', '秘書', '书记', '書記', '书法', '書法']
    },
    { trick: 'spin', words: ['跳舞', '舞', '踊', 'dance', 'dancing', 'nhảy múa', 'khiêu vũ', 'menari', 'dansa'], except: ['舞台', '鼓舞'] },
    { trick: 'waveBye', words: ['再见', '再見', 'さよなら', 'さようなら', 'goodbye', 'bye', 'farewell', 'tạm biệt', 'selamat tinggal'] },
    {
      trick: 'fireflies',
      words: ['光', 'ひかり', 'light', 'glow', 'ánh sáng', 'cahaya'],
      except: ['时光', '時光', '目光', '光是', '光阴', '光陰', '风光', '風光', '光临', '光臨', '光头', '光頭', '曝光', '眼光', '光棍', '观光', '觀光', '光荣', '光榮']
    },
    { trick: 'fish', words: ['海', 'sea', 'ocean', 'biển', 'laut'], except: ['脑海', '腦海', '人海', '上海', '海报', '海報', '海誓山盟'] }
  ]

  var CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
  function escapeRegExp(word) { return word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

  var MATCHERS = []
  KEYWORDS.forEach(function (entry) {
    var except = entry.except || []
    entry.words.forEach(function (word) {
      if (CJK.test(word)) {
        // 先把常用词涂成等长空白，再找关键字：位置不变
        var blanks = except.filter(function (common) { return common.indexOf(word) >= 0 })
        MATCHERS.push({
          trick: entry.trick,
          word: word,
          test: function (text) {
            var left = text
            for (var i = 0; i < blanks.length; i += 1) left = left.split(blanks[i]).join(new Array(blanks[i].length + 1).join('\u0000'))
            return left.indexOf(word)
          }
        })
      } else {
        // 同类字母间按整词匹配；紧邻的汉字或假名算边界
        var pattern = new RegExp('(?<![\\p{Script=Latin}\\p{N}\\p{M}])' + escapeRegExp(word) + '(?![\\p{Script=Latin}\\p{N}\\p{M}])', 'iu')
        MATCHERS.push({
          trick: entry.trick,
          word: word,
          test: function (text) { return text.search(pattern) }
        })
      }
    })
  })

  /** 一行里的全部关键字：每个小动作一个，按出现顺序返回小动作与命中的词。 */
  function keywordsIn(text) {
    var normalized = String(text || '').normalize('NFC')
    var found = new Map()
    MATCHERS.forEach(function (matcher) {
      var at = matcher.test(normalized)
      var had = found.get(matcher.trick)
      if (at >= 0 && (!had || at < had.at)) found.set(matcher.trick, { trick: matcher.trick, word: matcher.word, at: at })
    })
    var list = Array.from(found.values()).sort(function (a, b) { return a.at - b.at })
    return list.map(function (item) { return { trick: item.trick, word: item.word } })
  }

  /** 行内最早出现的关键字，没有返回 null。 */
  function keywordIn(text) {
    var list = keywordsIn(text)
    return list.length ? list[0] : null
  }

  /**
   * 角色闲置时一个小动作的权重：表权重 × 角色偏好。角色偏好的「仅关键字」小动作
   * 会以通常权重一半 × 偏好倍率在闲置时出现。
   */
  function weightOf(id, character) {
    var preferRow = PREFERENCES[character]
    var prefer = preferRow ? preferRow[id] : undefined
    var weight = TRICKS[id].weight > 0 ? TRICKS[id].weight : prefer ? 0.5 : 0
    return weight * (prefer === undefined ? 1 : prefer)
  }

  /** 角色的小动作冷却：偏好的来得更勤。 */
  function cooldownOf(id, character) {
    var preferRow = PREFERENCES[character]
    var prefer = preferRow && preferRow[id] !== undefined ? preferRow[id] : 1
    return TRICKS[id].cooldown / Math.max(1, prefer)
  }

  /** 进出时长（秒）：手落下，坐下经过蹲姿（tricks.js）。 */
  var EDGE = 0.3
  var FIRST_GAP = 3
  var GAP = [4, 10]
  var CALM_GAP = [8, 16]
  /** 两个关键字道具之间，以及同一关键字再次出现前的间隔。 */
  var KEYWORD_GAP = 25
  var KEYWORD_AGAIN = 90
  var RECENT = 3

  var FREE_ACTS = { listen: true, look: true }

  function allows(need, input) {
    if (input.act === 'walk') return false
    if (need === 'head') return true
    if (!FREE_ACTS[input.act]) return false
    return need === 'free' || input.standing
  }

  /** 小的带种子随机数生成器：同一首歌每次的小动作顺序一致。 */
  function random(seed) {
    var a = seed >>> 0
    return function () {
      a = (a + 0x6d2b79f5) >>> 0
      var t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  function createPet(seed) {
    if (seed === undefined) seed = 1
    var rand = random(seed)
    var clock = 0
    var doing = null
    var wait = FIRST_GAP
    var endedAt = new Map()
    var keywordAt = new Map()
    var lastKeyword = -Infinity
    var recent = []
    var lineSeen = -1
    /** 本行尚未冷却的关键字，按顺序：停留点与主题允许的第一个冒出来。 */
    var pending = null
    /** 调试口要求的小动作：停留点允许就立刻开始，别的都不检查。 */
    var forced = null

    function reset(nextSeed) {
      if (nextSeed === undefined) nextSeed = seed
      rand = random(nextSeed)
      clock = 0
      doing = null
      wait = FIRST_GAP
      endedAt.clear()
      keywordAt.clear()
      lastKeyword = -Infinity
      recent = []
      lineSeen = -1
      pending = null
      forced = null
    }

    function between(range, calm) {
      return (range[0] + (range[1] - range[0]) * rand()) * (calm ? 1.5 : 1)
    }

    function fits(id, input, keyword) {
      var def = TRICKS[id]
      if (input.calm && !def.calm) return false
      if (!allows(def.need, input)) return false
      if (!keyword && clock - (endedAt.has(id) ? endedAt.get(id) : -Infinity) < cooldownOf(id, input.character)) return false
      return input.left > def.seconds[0] * (input.calm ? 1.5 : 1) + EDGE
    }

    function start(id, input, keyword) {
      var length = Math.min(between(TRICKS[id].seconds, input.calm), input.left - EDGE)
      recent = recent.filter(function (other) { return other !== id }).concat([id]).slice(-RECENT)
      return { id: id, age: 0, clock: 0, length: length, keyword: keyword, variant: rand() }
    }

    function finish(calm) {
      if (!doing) return
      endedAt.set(doing.id, clock)
      doing = null
      wait = between(calm ? CALM_GAP : GAP, false)
    }

    function pickIdle(input) {
      var usable = TRICK_IDS.filter(function (id) { return fits(id, input, false) && weightOf(id, input.character) > 0 })
      // 不要最近三个，除非那样一个都不剩（平静主题的飞机上只有三个）：那就只避开最近一个
      var fresh = usable.filter(function (id) { return recent.indexOf(id) < 0 })
      var pool = fresh.length > 0
        ? fresh
        : usable.filter(function (id) { return id !== recent[recent.length - 1] })
      var candidates = pool.map(function (id) { return [id, weightOf(id, input.character)] })
      var total = candidates.reduce(function (sum, item) { return sum + item[1] }, 0)
      if (total <= 0) return null
      var roll = rand() * total
      for (var i = 0; i < candidates.length; i += 1) {
        roll -= candidates[i][1]
        if (roll <= 0) return candidates[i][0]
      }
      return candidates[candidates.length - 1][0]
    }

    /** 一个场景帧；返回该帧结束后仍在进行的小动作，没有则 null。 */
    function step(input) {
      if (input.still) {
        // 立刻收掉，冷静期从这里起算
        if (doing) endedAt.set(doing.id, clock)
        doing = null
        return null
      }
      var dt = Math.max(0, Math.min(0.25, input.dt))
      clock += dt
      // 新的一行：只找一次关键字，行内第一个不在冷却里的。它在这一行里等停留点或音乐允许
      if (input.line && input.line.index !== lineSeen) {
        lineSeen = input.line.index
        var tricks = clock - lastKeyword < KEYWORD_GAP ? []
          : keywordsIn(input.line.text)
            .map(function (hit) { return hit.trick })
            .filter(function (trick) { return clock - (keywordAt.has(trick) ? keywordAt.get(trick) : -Infinity) >= KEYWORD_AGAIN })
        pending = tricks.length > 0 ? { tricks: tricks, line: input.line.index } : null
      }
      if (pending && (!input.line || input.line.index !== pending.line)) pending = null

      if (doing) {
        doing.age += dt
        doing.clock += dt * (input.calm ? 0.5 : 1)
        // 音乐接管，或停留点不再允许：走收尾段提前退出，不硬切
        var ending = input.busy || !allows(TRICKS[doing.id].need, input) || (input.calm && !TRICKS[doing.id].calm)
        if (ending) putAway()
        if (doing.age >= doing.length) finish(input.calm)
      }
      if (input.busy) return doing && Object.assign({}, doing)
      if (forced && !doing && allows(TRICKS[forced].need, input)) {
        doing = start(forced, Object.assign({}, input, { left: Math.max(input.left, 10) }), false)
        forced = null
      }
      var ready = pending && (!doing || !doing.keyword)
        ? pending.tricks.find(function (trick) { return fits(trick, input, true) })
        : undefined
      if (ready) {
        // 关键字道具优先于闲置小动作：那个先收掉
        putAway()
        if (!doing) {
          doing = start(ready, input, true)
          keywordAt.set(ready, clock)
          lastKeyword = clock
          pending = null
        }
      }
      if (!doing) {
        wait -= dt
        if (wait <= 0) {
          var id = pickIdle(input)
          if (id) doing = start(id, input, false)
          else wait = 1
        }
      }
      return doing && Object.assign({}, doing)
    }

    /** 把小动作走收尾段收掉（如果还没在收尾）。 */
    function putAway() {
      if (doing && doing.length - doing.age > EDGE) doing.length = doing.age + EDGE
    }

    /** seek：收掉当前小动作，并重新看一下进度条下的那一行有没有关键字。 */
    function seek() {
      putAway()
      lineSeen = -1
      pending = null
    }

    /** 调试口（runtime 的 __tuneDebug）：收掉当前小动作，下一个位类允许时播它。 */
    function force(id) {
      if (!(id in TRICKS)) return
      putAway()
      forced = id
    }

    return { step: step, reset: reset, seek: seek, force: force }
  }

  window.FoliaTunePet = {
    TRICKS: TRICKS,
    TRICK_IDS: TRICK_IDS,
    PREFERENCES: PREFERENCES,
    KEYWORDS: KEYWORDS,
    keywordsIn: keywordsIn,
    keywordIn: keywordIn,
    weightOf: weightOf,
    cooldownOf: cooldownOf,
    EDGE: EDGE,
    allows: allows,
    createPet: createPet
  }
})()
