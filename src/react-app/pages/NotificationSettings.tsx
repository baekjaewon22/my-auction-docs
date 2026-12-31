import { useState } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Bell, ExternalLink } from 'lucide-react';
import WebPushSettings from '../components/WebPushSettings';

const androidNotificationSettings = registerPlugin<{
  open(): Promise<void>;
}>('AndroidNotificationSettings');

export default function NotificationSettings() {
  const [error, setError] = useState('');
  const isAndroidApp = Capacitor.getPlatform() === 'android';

  const openAndroidSettings = async () => {
    setError('');
    try {
      await androidNotificationSettings.open();
    } catch {
      setError('Android 설정에서 앱 → MyAuction Office → 알림을 열어 주세요.');
    }
  };

  return (
    <div className="page">
      <div className="page-header">
        <h2>알림 설정</h2>
      </div>
      {isAndroidApp ? (
        <section className="profile-section">
          <div className="web-push-title">
            <div><Bell size={20} aria-hidden="true" /><h3>Android 앱 알림</h3></div>
          </div>
          <p className="web-push-description">Android 설정에서 이 앱의 알림 권한을 확인할 수 있습니다. 앱 푸시 수신은 아직 제공되지 않습니다.</p>
          <div className="web-push-actions">
            <button type="button" className="btn btn-primary" onClick={openAndroidSettings}>
              <ExternalLink size={15} aria-hidden="true" /> Android 알림 설정 열기
            </button>
          </div>
          {error && <p role="alert" className="web-push-notice is-error">{error}</p>}
        </section>
      ) : <WebPushSettings />}
    </div>
  );
}
