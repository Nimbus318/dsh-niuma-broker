const SKIP_RAW_CITY_RE = /^(?:中国|国内|全国|全国各地|不限|地区不限|工作地不限|城市不限|多地|未注明|其他|其它|待定|详见正文|china|mainland\s+china|nationwide|anywhere|multiple(?:\s+locations)?|unknown|tbd|n\/a)$/iu
const NATIONWIDE_RE = /^(?:中国|国内|全国|全国各地|不限|地区不限|工作地不限|城市不限|多地|nationwide|anywhere\s+in\s+china|multiple(?:\s+locations)?)$/iu
const UNSPECIFIED_RE = /^(?:未注明|其他|其它|待定|详见正文|unknown|tbd|n\/a|-+|—+)$/iu
const PROVINCE_PREFIX_RE = /^(?:中国|国内|中华人民共和国|广东省?|浙江省?|江苏省?|四川省?|湖北省?|陕西省?|福建省?|安徽省?|湖南省?|山东省?|河南省?|河北省?|辽宁省?|黑龙江省?|吉林省?|云南省?|贵州省?|山西省?|江西省?|青海省?|甘肃省?|海南省?|内蒙古(?:自治区)?|广西(?:壮族自治区)?|新疆(?:维吾尔自治区)?|宁夏(?:回族自治区)?|西藏(?:自治区)?)[·/\-\s,]*/iu
const NON_CITY_ORG_RE = /(?:&|类$|部门?$|事业部$|体系$|集团$|团队$|中心$|研究院$|工作室$|职能$|智企$|零售$|互娱$|^(?:研发|技术|算法|产品|运营|设计|市场|销售|法务|财务|工程|安全|运维|测试|行政|人力)$)/u
const TRAILING_COUNTRY_RE = /\s*(?:,\s*)?(?:china|中国|usa|united\s+states|uk|united\s+kingdom|singapore|japan|germany|france|canada|australia)$/iu

export const REMOTE_RE = /(?<![a-z0-9])(?:remote|wfh|work[\s-]+from[\s-]+home|telecommute|fully[\s-]+remote)(?![a-z0-9])|远程(?:办公)?|居家办公/iu
export const HYBRID_RE = /(?<![a-z0-9])hybrid(?![a-z0-9])|混合(?:办公)?/iu
export const ONSITE_RE = /(?<![a-z0-9])(?:on[\s-]?site|in[\s-]?office)(?![a-z0-9])|现场办公|线下办公|坐班/iu

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function compileAlias(alias) {
  if (alias instanceof RegExp) return alias
  const str = String(alias)
  const escaped = escapeRegex(str)
  if (/^[a-z0-9]/iu.test(str)) {
    return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'iu')
  }
  return new RegExp(escaped, 'iu')
}

const RAW_PLACE_RULES = [
  { id: 'shanghai', zh: '上海', en: 'Shanghai', addToken: '上海', country: 'cn', aliases: ['上海', 'shanghai'] },
  { id: 'beijing', zh: '北京', en: 'Beijing', addToken: '北京', country: 'cn', aliases: ['北京', 'beijing'] },
  { id: 'shenzhen', zh: '深圳', en: 'Shenzhen', addToken: '深圳', country: 'cn', aliases: ['深圳', 'shenzhen'] },
  { id: 'hangzhou', zh: '杭州', en: 'Hangzhou', addToken: '杭州', country: 'cn', aliases: ['杭州', 'hangzhou'] },
  { id: 'guangzhou', zh: '广州', en: 'Guangzhou', addToken: '广州', country: 'cn', aliases: ['广州', 'guangzhou'] },
  { id: 'chengdu', zh: '成都', en: 'Chengdu', addToken: '成都', country: 'cn', aliases: ['成都', 'chengdu'] },
  { id: 'nanjing', zh: '南京', en: 'Nanjing', addToken: '南京', country: 'cn', aliases: ['南京', 'nanjing'] },
  { id: 'suzhou', zh: '苏州', en: 'Suzhou', addToken: '苏州', country: 'cn', aliases: ['苏州', 'suzhou'] },
  { id: 'wuhan', zh: '武汉', en: 'Wuhan', addToken: '武汉', country: 'cn', aliases: ['武汉', 'wuhan'] },
  { id: 'xian', zh: '西安', en: "Xi'an", addToken: '西安', country: 'cn', aliases: ['西安', 'xian', "xi'an"] },
  { id: 'chongqing', zh: '重庆', en: 'Chongqing', addToken: '重庆', country: 'cn', aliases: ['重庆', 'chongqing'] },
  { id: 'tianjin', zh: '天津', en: 'Tianjin', addToken: '天津', country: 'cn', aliases: ['天津', 'tianjin'] },
  { id: 'xiamen', zh: '厦门', en: 'Xiamen', addToken: '厦门', country: 'cn', aliases: ['厦门', 'xiamen'] },
  { id: 'hefei', zh: '合肥', en: 'Hefei', addToken: '合肥', country: 'cn', aliases: ['合肥', 'hefei'] },
  { id: 'changsha', zh: '长沙', en: 'Changsha', addToken: '长沙', country: 'cn', aliases: ['长沙', 'changsha'] },
  { id: 'zhuhai', zh: '珠海', en: 'Zhuhai', addToken: '珠海', country: 'cn', aliases: ['珠海', 'zhuhai'] },
  { id: 'qingdao', zh: '青岛', en: 'Qingdao', addToken: '青岛', country: 'cn', aliases: ['青岛', 'qingdao'] },
  { id: 'dalian', zh: '大连', en: 'Dalian', addToken: '大连', country: 'cn', aliases: ['大连', 'dalian'] },
  {
    id: 'hongkong',
    zh: '香港',
    en: 'Hong Kong',
    addToken: '香港',
    country: 'hk',
    aliases: ['香港', 'hong kong', '新界', 'new territories', /九龙(?!(?:坡|湖|山|镇|村|关))/iu, 'kowloon', '港岛', '香港岛', 'hong kong island'],
  },
  { id: 'macau', zh: '澳门', en: 'Macau', addToken: '澳门', country: 'mo', aliases: ['澳门', 'macau', 'macao'] },
  { id: 'taipei', zh: '台北', en: 'Taipei', addToken: '台北', country: 'tw', aliases: ['台北', 'taipei', '台湾', 'taiwan'] },
  { id: 'singapore', zh: '新加坡', en: 'Singapore', addToken: '新加坡', country: 'sg', aliases: ['新加坡', 'singapore'] },
  {
    id: 'sanfrancisco',
    zh: '旧金山湾区',
    en: 'San Francisco Bay Area',
    addToken: '旧金山',
    country: 'us',
    aliases: ['旧金山', '湾区', '硅谷', 'san francisco', 'bay area', 'palo alto', 'mountain view', 'menlo park', 'sunnyvale', 'san jose', 'sf'],
  },
  { id: 'seattle', zh: '西雅图', en: 'Seattle', addToken: '西雅图', country: 'us', aliases: ['西雅图', 'seattle', 'bellevue', 'redmond'] },
  { id: 'newyork', zh: '纽约', en: 'New York', addToken: '纽约', country: 'us', aliases: ['纽约', 'new york', 'nyc'] },
  { id: 'london', zh: '伦敦', en: 'London', addToken: '伦敦', country: 'uk', aliases: ['伦敦', 'london'] },
  { id: 'tokyo', zh: '东京', en: 'Tokyo', addToken: '东京', country: 'jp', aliases: ['东京', 'tokyo'] },
  { id: 'seoul', zh: '首尔', en: 'Seoul', addToken: '首尔', country: 'kr', aliases: ['首尔', 'seoul'] },
  { id: 'dublin', zh: '都柏林', en: 'Dublin', addToken: '都柏林', country: 'ie', aliases: ['都柏林', 'dublin'] },
  { id: 'berlin', zh: '柏林', en: 'Berlin', addToken: '柏林', country: 'de', aliases: ['柏林', 'berlin'] },
  { id: 'paris', zh: '巴黎', en: 'Paris', addToken: '巴黎', country: 'fr', aliases: ['巴黎', 'paris'] },
  { id: 'sydney', zh: '悉尼', en: 'Sydney', addToken: '悉尼', country: 'au', aliases: ['悉尼', 'sydney'] },
  { id: 'toronto', zh: '多伦多', en: 'Toronto', addToken: '多伦多', country: 'ca', aliases: ['多伦多', 'toronto'] },
  { id: 'vancouver', zh: '温哥华', en: 'Vancouver', addToken: '温哥华', country: 'ca', aliases: ['温哥华', 'vancouver'] },
]

export const PLACE_RULES = RAW_PLACE_RULES.map(rule => ({
  ...rule,
  patterns: rule.aliases.map(compileAlias),
}))

export const PLACE_RULE_BY_ID = new Map(PLACE_RULES.map(r => [r.id, r]))

function detectWorkModeFromText(text = '', explicitWorkMode = '') {
  const explicit = String(explicitWorkMode || '').trim().toLowerCase()
  if (explicit === 'remote' || explicit === 'hybrid' || explicit === 'onsite') return explicit
  if (REMOTE_RE.test(text)) return 'remote'
  if (HYBRID_RE.test(text)) return 'hybrid'
  if (ONSITE_RE.test(text)) return 'onsite'
  return 'unknown'
}

function detectRemoteRegion(text = '') {
  const low = String(text || '').toLowerCase()
  if (/(?:us\b|u\.s\.|united states|美国|北美)/iu.test(low)) return 'us'
  if (/(?:uk\b|united kingdom|英国)/iu.test(low)) return 'uk'
  if (/(?:eu\b|europe|欧洲)/iu.test(low)) return 'europe'
  if (/(?:china|中国|国内)/iu.test(low)) return 'cn'
  if (/(?:global|worldwide|全球)/iu.test(low)) return 'global'
  return ''
}

function resolvePlaceFromSegment(segment = '') {
  const clean = String(segment || '')
    .trim()
    .replace(PROVINCE_PREFIX_RE, '')
    .replace(TRAILING_COUNTRY_RE, '')
    .replace(/市$/u, '')
    .trim()
  if (!clean) return null
  for (const rule of PLACE_RULES) {
    if (rule.patterns.some(re => re.test(clean))) return rule
  }
  return null
}

function cleanCustomCityToken(segment = '') {
  let clean = String(segment || '').trim()
  clean = clean
    .replace(REMOTE_RE, '')
    .replace(HYBRID_RE, '')
    .replace(ONSITE_RE, '')
    .replace(PROVINCE_PREFIX_RE, '')
    .replace(TRAILING_COUNTRY_RE, '')
    .replace(/[()（）【】[\]]/gu, '')
    .replace(/市$/u, '')
    .trim()
  if (!clean || clean.length > 16 || SKIP_RAW_CITY_RE.test(clean)) return ''
  // Ignore obvious non-city qualifiers, business-group acronyms (CSIG/ACG/TEG), and department/category labels
  if (/^(?:境内|全球|海外|境外|europe|us|usa|apac|emea|amer)$/iu.test(clean)) return ''
  if (/^[A-Z]{2,6}$/.test(clean) || NON_CITY_ORG_RE.test(clean)) return ''
  return clean
}

export function resolveCityTokenToId(rawToken = '') {
  const clean = String(rawToken || '').trim().replace(/市$/u, '').trim()
  if (!clean) return ''
  if (REMOTE_RE.test(clean)) return 'remote'
  const rule = resolvePlaceFromSegment(clean)
  if (rule) return rule.id
  return `city:${clean.toLowerCase()}`
}

/**
 * Parses ONLY explicit job location + workMode metadata (NEVER title, orgUnit, or full JD prose).
 */
export function normalizeJobLocation(jobOrString, locale = 'zh') {
  const isEn = locale === 'en'
  const rawLocation = typeof jobOrString === 'string'
    ? jobOrString
    : String(jobOrString?.rawLocation ?? jobOrString?.location ?? '').trim()
  const explicitWorkMode = typeof jobOrString === 'object' && jobOrString !== null
    ? String(jobOrString.workMode || '').trim().toLowerCase()
    : ''

  if (!rawLocation) {
    const mode = explicitWorkMode === 'remote' || explicitWorkMode === 'hybrid' || explicitWorkMode === 'onsite'
      ? explicitWorkMode
      : 'unknown'
    return {
      options: [],
      cityIds: new Set(),
      cities: [],
      workMode: mode,
      isRemote: mode === 'remote',
      isHybrid: mode === 'hybrid',
      locationKind: mode === 'remote' ? 'remote_only' : 'unspecified',
      rawLocation: '',
      displayLabels: [],
    }
  }

  // Strip legacy "<location> · <orgUnit/category>" suffixes (e.g. "深圳 · CSIG", "杭州市 · 网易智企", "上海 · 程序&技术类")
  // while keeping spaced middle-dot city pairs such as "北京 · 上海".
  const cleanedLocation = (() => {
    const parts = rawLocation.split(/\s+·\s+/u).map(s => s.trim()).filter(Boolean)
    if (parts.length <= 1) return rawLocation
    const kept = [parts[0]]
    for (let i = 1; i < parts.length; i += 1) {
      const seg = parts[i]
      if (resolvePlaceFromSegment(seg) || REMOTE_RE.test(seg) || NATIONWIDE_RE.test(seg) || /[\u4e00-\u9fff]{2,5}(?:市|州|县|区)$/u.test(seg)) {
        kept.push(seg)
      }
    }
    return kept.join(' / ')
  })()

  // Split disjunctive location options first ("上海现场或美国境内远程", "Shanghai / Beijing", "Hybrid, Shanghai")
  const optionClauses = cleanedLocation
    .split(/\s*(?:或者?|\/|\||;|；)\s*/u)
    .map(c => c.trim())
    .filter(Boolean)

  const options = []
  const cityIds = new Set()
  const cities = []
  const seenCityId = new Set()
  const displayLabels = []
  let hasRemoteOption = explicitWorkMode === 'remote'
  let hasHybridOption = explicitWorkMode === 'hybrid'
  let hasOnsiteOption = explicitWorkMode === 'onsite'
  let sawNationwide = false

  const pushCity = (cityId, cityLabel, addToken, rawLabel, mode, region) => {
    options.push({
      cityId,
      cityLabel,
      addToken,
      workMode: mode,
      remoteRegion: region,
      raw: rawLabel,
    })
    if (cityId && !seenCityId.has(cityId)) {
      seenCityId.add(cityId)
      cityIds.add(cityId)
      cities.push({ id: cityId, label: cityLabel, addToken })
    }
    if (rawLabel && !displayLabels.includes(rawLabel)) displayLabels.push(rawLabel)
  }

  for (const clause of optionClauses) {
    const clauseMode = detectWorkModeFromText(clause, explicitWorkMode)
    if (clauseMode === 'remote') hasRemoteOption = true
    else if (clauseMode === 'hybrid') hasHybridOption = true
    else if (clauseMode === 'onsite') hasOnsiteOption = true
    const remoteRegion = clauseMode === 'remote' ? detectRemoteRegion(clause) : ''

    if (NATIONWIDE_RE.test(clause)) {
      sawNationwide = true
      options.push({ cityId: null, cityLabel: '', addToken: '', workMode: clauseMode, remoteRegion, raw: clause })
      continue
    }
    if (UNSPECIFIED_RE.test(clause)) {
      continue
    }

    const subTokens = clause.split(/\s*[,，、]+\s*/u).map(s => s.trim()).filter(Boolean)
    let matchedAnyPlaceInClause = false
    for (const rawTok of subTokens) {
      // Split whitespace-separated CJK cities ("远程 北京" -> ["远程", "北京"], "浙江·杭州市 内蒙古·乌兰察布市") without breaking multi-word English cities.
      const innerTokens = rawTok.split(/\s+(?=[\u4e00-\u9fff])|(?<=[\u4e00-\u9fff])\s+/u).map(s => s.trim()).filter(Boolean)
      for (const tok of innerTokens) {
        if (NATIONWIDE_RE.test(tok)) {
          sawNationwide = true
          continue
        }
        if (UNSPECIFIED_RE.test(tok)) continue
        const rule = resolvePlaceFromSegment(tok)
        if (rule) {
          matchedAnyPlaceInClause = true
          pushCity(rule.id, isEn ? rule.en : rule.zh, rule.addToken, tok, clauseMode, remoteRegion)
        } else if (!REMOTE_RE.test(tok) && !HYBRID_RE.test(tok) && !ONSITE_RE.test(tok)) {
          const nestedRule = PLACE_RULES.find(r => r.patterns.some(re => re.test(tok)))
          if (nestedRule) {
            matchedAnyPlaceInClause = true
            pushCity(nestedRule.id, isEn ? nestedRule.en : nestedRule.zh, nestedRule.addToken, tok, clauseMode, remoteRegion)
          } else {
            const custom = cleanCustomCityToken(tok)
            if (custom) {
              matchedAnyPlaceInClause = true
              pushCity(`city:${custom.toLowerCase()}`, custom, custom, custom, clauseMode, remoteRegion)
            }
          }
        }
      }
    }

    if (!matchedAnyPlaceInClause && (clauseMode === 'remote' || clauseMode === 'hybrid')) {
      options.push({
        cityId: null,
        cityLabel: '',
        addToken: clauseMode === 'remote' ? (isEn ? 'Remote' : '远程') : '',
        workMode: clauseMode,
        remoteRegion,
        raw: clause,
      })
    }
  }

  let workMode = 'unknown'
  if (hasHybridOption) workMode = 'hybrid'
  else if (hasRemoteOption && !hasOnsiteOption && cityIds.size === 0) workMode = 'remote'
  else if (hasRemoteOption) workMode = 'remote'
  else if (hasOnsiteOption) workMode = 'onsite'

  let locationKind = 'unspecified'
  if (cityIds.size > 0) locationKind = 'city'
  else if (hasRemoteOption) locationKind = 'remote_only'
  else if (sawNationwide) locationKind = 'nationwide'

  return {
    options,
    cityIds,
    cities,
    workMode,
    isRemote: hasRemoteOption,
    isHybrid: hasHybridOption,
    locationKind,
    rawLocation,
    displayLabels,
  }
}

export function resolvePrimaryCity(rawLocation = '', locale = 'zh') {
  const isEn = locale === 'en'
  const norm = normalizeJobLocation(String(rawLocation || ''), locale)
  if (norm.cities.length > 0) return norm.cities[0]
  if (norm.isRemote) {
    return {
      id: 'remote',
      label: isEn ? 'Remote / Hybrid' : '远程 / 混合',
      addToken: isEn ? 'Remote' : '远程',
    }
  }
  return null
}
