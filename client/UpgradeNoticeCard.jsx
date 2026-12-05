import React from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useI18n } from './i18n.jsx'
import { resolveV020UpgradeNotice, V020_UPGRADE_NOTICE_DISMISSED_KEY } from './shared.js'
import { getActiveProfileKey, readProfileLocal, writeProfileLocal } from './profile-storage.js'

export default function UpgradeNoticeCard({ state = null, profileKey: explicitProfileKey = '', onDismiss = null }) {
  const { t } = useI18n()
  const profileKey = String(explicitProfileKey || state?.profileKey || getActiveProfileKey() || '').trim()
  const [dismissed, setDismissed] = React.useState(() => (
    Boolean(profileKey && readProfileLocal(V020_UPGRADE_NOTICE_DISMISSED_KEY, { profileKey }) === '1')
  ))

  React.useEffect(() => {
    setDismissed(Boolean(profileKey && readProfileLocal(V020_UPGRADE_NOTICE_DISMISSED_KEY, { profileKey }) === '1'))
  }, [profileKey])

  const notice = resolveV020UpgradeNotice({ state, dismissedBefore: dismissed })
  if (!notice.show) return null

  const handleDismiss = () => {
    if (profileKey) {
      writeProfileLocal(V020_UPGRADE_NOTICE_DISMISSED_KEY, '1', { profileKey })
    }
    setDismissed(true)
    onDismiss?.(profileKey)
  }

  return (
    <div className="ca-upgrade-notice-wrap">
      <section
        className="ca-upgrade-notice"
        data-v020-upgrade-notice="1"
        aria-label={t('upgradeNotice.badge')}
      >
        <div className="ca-upgrade-notice-head">
          <div className="ca-upgrade-notice-title-row">
            <span className="ca-upgrade-notice-tick" aria-hidden="true" />
            <span className="ca-upgrade-notice-badge">{t('upgradeNotice.badge')}</span>
            <strong className="ca-upgrade-notice-title">{t('upgradeNotice.title')}</strong>
          </div>
          <Button variant="outline" size="sm" onClick={handleDismiss}>
            {t('upgradeNotice.dismiss')}
          </Button>
        </div>
        <ul className="ca-upgrade-notice-list">
          <li>
            <strong>{t('upgradeNotice.sidebarTitle')}</strong>
            <span>{t('upgradeNotice.sidebarBody')}</span>
          </li>
          <li>
            <strong>{t('upgradeNotice.radarTitle')}</strong>
            <span>{t('upgradeNotice.radarBody')}</span>
          </li>
          <li>
            <strong>{t('upgradeNotice.companionTitle')}</strong>
            <span>{t('upgradeNotice.companionBody')}</span>
          </li>
        </ul>
      </section>
    </div>
  )
}
