const list = value => (Array.isArray(value) ? value : [])

export function buildGapStudyPrompt({ skill, count, goal, locale }) {
  if (locale === 'en') {
    return [
      `${count || 'Several'} target roles highlight "${skill}"${goal ? ` (goal: ${goal})` : ''}, which isn't clearly evidenced on my resume yet.`,
      'First check my current situation in 1 short line:',
      '1) If I am currently employed: help design a practical 1–2 week deliverable I can own at work;',
      '2) If I already did similar work: help verify the facts so we can log it;',
      '3) If I am between roles: suggest a compact verifiable project or portfolio angle rather than assuming I am employed.',
    ].join('\n')
  }
  return [
    `目标岗位里有 ${count || '多个'} 个提到「${skill}」${goal ? `（方向：${goal}）` : ''}，目前我的简历里还没有这块证明。`,
    '请先用 1 句话确认我现在的处境：',
    '1）如果我正在职：帮我设计一个 1～2 周内就能在日常工作中顺手落地并产出的切入点；',
    '2）如果我其实做过类似的事：帮我核实并记成工作记录；',
    '3）如果我目前待业空窗：帮我设计一个轻量可验证的练习或作品思路，不要默认我在职。',
  ].join('\n')
}

export function buildResumeWeavePrompt({ title, detail, locale }) {
  if (locale === 'en') {
    return `Please weave my approved, shareable work experience related to "${title}" into my default master resume concisely without fabricating facts.${detail ? ` Context: ${detail}` : ''}`
  }
  return `请结合我已确认且允许使用的工作成果中与「${title}」相关的真实经历，帮我自然补进默认简历里，严格基于已有事实不编造。${detail ? `参考信息：${detail}` : ''}`
}

export function buildCompanyAnomalyPrompt({ company, kind, openNow, openedPostSeed7d, stale14dCount, closed28d, fitCount, goal, locale }) {
  if (locale === 'en') {
    if (kind === 'churning') {
      return `Notice on ${company}: ${openedPostSeed7d || openNow} recent openings and ${closed28d ?? 0} closed in 28d (fit: ${fitCount})${goal ? ` for ${goal}` : ''}. Help check these listings and distinguish real headcount expansion from churn/backfill before I invest time.`
    }
    if (kind === 'surge_no_fit') {
      return `Notice on ${company}: ${openedPostSeed7d} newly added roles in 7d (${openNow} open total), yet 0 currently match my target${goal ? ` (${goal})` : ''}. Help inspect why these new openings don't align—is the company hiring a different track/level, or should I adjust my search scope or resume framing?`
    }
    return `Notice on ${company}: ${openNow} open roles (${stale14dCount} unchanged 14d+, ${openedPostSeed7d} new in 7d, fit: ${fitCount})${goal ? ` for ${goal}` : ''}. Help check whether these are fresh openings or aged/mismatched listings.`
  }
  if (kind === 'churning') {
    return `看到「${company}」最近新开与关闭都比较多（当前在招 ${openNow} 岗、近 28 天关闭 ${closed28d ?? 0} 岗、对口适合 ${fitCount} 岗）${goal ? `，我的方向是 ${goal}` : ''}。帮我对照看看这是业务扩招还是频繁换人补缺，值不值得重点跟进。`
  }
  if (kind === 'surge_no_fit') {
    return `看到「${company}」近 7 天新开了 ${openedPostSeed7d} 个岗位（当前共在招 ${openNow} 岗），但目前没有匹配我目标的岗位${goal ? `（我的方向：${goal}）` : ''}。帮我排查一下是新开岗位方向/职级不对口，还是我的搜索词或简历表达可以调整。`
  }
  return `看到「${company}」当前在招 ${openNow} 岗（近 7 天新开 ${openedPostSeed7d} 岗，两周未更新 ${stale14dCount} 岗，对口适合 ${fitCount} 岗）${goal ? `，我的方向是 ${goal}` : ''}。帮我排查一下这里面哪些是真正在招的新岗、哪些可能是久未更新的旧岗。`
}

export function buildCityExpandPrompt({ city, count, openTargetCount = 0, goal, locale }) {
  if (locale === 'en') {
    return [
      `"${city}" is outside my target cities (${goal ? `track: ${goal}; ` : ''}${openTargetCount} open roles currently in target).`,
      `Adding "${city}" unlocks ${count} net new non-overlapping matching roles. Help me weigh whether expanding my target cities to include "${city}" is worth the relocation/commute tradeoff.`,
    ].join('\n')
  }
  return [
    `「${city}」目前不在我的求职目标城市里（${goal ? `当前方向：${goal}，` : ''}现目标范围内共 ${openTargetCount} 个在招岗）。`,
    `将「${city}」加入目标后净新增 ${count} 个不重复的对口岗位。帮我结合岗位增量与跨城成本，分析值不值得把「${city}」加入目标范围。`,
  ].join('\n')
}

export function buildRecalibratePrompt({
  goal,
  targetCities,
  careerLevel,
  evaluatedCount = 0,
  targetOpen,
  allOpen,
  targetFit,
  allFit,
  levelGapCount,
  offTargetCity,
  locale,
}) {
  const extraCities = list(targetCities).filter(Boolean)
  const cityNote = extraCities.length > 0
    ? (locale === 'en' ? `, target cities: ${extraCities.join(', ')}` : `，目标城市：${extraCities.join(' / ')}`)
    : ''
  const scopeParts = [
    goal ? (locale === 'en' ? `current goal: ${goal}${cityNote}` : `当前方向：${goal}${cityNote}`) : (extraCities.length > 0 ? `${locale === 'en' ? 'target cities: ' : '目标城市：'}${extraCities.join(' / ')}` : ''),
    careerLevel ? (locale === 'en' ? `level: ${careerLevel}` : `期望职级：${careerLevel}`) : '',
  ].filter(Boolean)
  const scopeClause = scopeParts.length > 0 ? `（${scopeParts.join(locale === 'en' ? '; ' : '，')}）` : ''
  if (locale === 'en') {
    const scopeClauseEn = scopeParts.length > 0 ? ` (${scopeParts.join('; ')})` : ''
    const signalLine = evaluatedCount > 0
      ? `Current signals: ${targetFit} ready roles in matching scope (${targetOpen} open) vs ${allFit} across all tracked roles (${allOpen} open)${levelGapCount > 0 ? `; ${levelGapCount} roles flagged for years or level gaps` : ''}${offTargetCity ? `; ${offTargetCity} also has outside-goal roles` : ''}.`
      : `Current signals: ${targetOpen} open roles in matching scope (${allOpen} open total), not yet re-screened under this goal${offTargetCity ? `; ${offTargetCity} also has outside-goal roles` : ''}.`
    return [
      `Help me review my job direction and seniority target${scopeClauseEn}.`,
      signalLine,
      'Walk me through whether to adjust target seniority, adjacent tracks, or city scope.',
    ].join('\n')
  }
  const signalLine = evaluatedCount > 0
    ? `目前信号：对口范围内可投 ${targetFit} 岗（在招 ${targetOpen} 岗），全部岗位里可投 ${allFit} 岗（在招 ${allOpen} 岗）${levelGapCount > 0 ? `；有 ${levelGapCount} 个对口岗卡在年限或条件` : ''}${offTargetCity ? `；另外「${offTargetCity}」也有一批目标外机会` : ''}。`
    : `目前信号：对口范围内在招 ${targetOpen} 岗（全部在招 ${allOpen} 岗），尚未按当前目标重筛${offTargetCity ? `；另外「${offTargetCity}」也有一批目标外机会` : ''}。`
  return [
    `请帮我一起评估一下目前的求职方向与职级定位${scopeClause}。`,
    signalLine,
    '帮我判断是该微调职级期望、拓宽相邻岗位方向，还是调整城市范围。',
  ].join('\n')
}

export function buildTailorResumePrompt({ topLines, goal, locale }) {
  const cited = list(topLines).map(l => l.text).filter(Boolean).slice(0, 2)
  const jdCites = list(topLines)
    .flatMap(l => list(l.sampleJobs))
    .map(j => `${j.company || ''} ${j.title || ''}`.trim())
    .filter(Boolean)
    .slice(0, 3)
  if (locale === 'en') {
    return [
      `Please inspect my main resume against target JDs${goal ? ` (${goal})` : ''} and propose concise edits without fabricating facts.`,
      cited.length ? `Top resonating resume points: ${cited.join(' | ')}` : '',
      jdCites.length ? `Matching target roles citing these: ${jdCites.join(' · ')}` : '',
      'Help sharpen measurable outcomes aligned with the JD requirements above.',
    ].filter(Boolean).join('\n')
  }
  return [
    `请对照目标岗位 JD${goal ? `（${goal}）` : ''}帮我检查主简历并给出可落地的修改建议，严格基于已有事实不编造。`,
    cited.length ? `目前最受目标岗位认可的经历：${cited.join(' ｜ ')}` : '',
    jdCites.length ? `引用到这些经历的代表岗位：${jdCites.join(' · ')}` : '',
    '请结合这些岗位 JD 的具体要求，帮我进一步突出可量化的业务或技术成果。',
  ].filter(Boolean).join('\n')
}
