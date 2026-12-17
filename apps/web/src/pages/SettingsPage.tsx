import { Database, Tags } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { DataPage } from './DataPage';
import { LabelsPage } from './LabelsPage';

type SettingsTab = 'data' | 'labels';

export function SettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab: SettingsTab = searchParams.get('tab') === 'labels' ? 'labels' : 'data';

  function selectTab(next: SettingsTab) {
    setSearchParams({ tab: next });
  }

  return (
    <section className="page settings-page">
      <header className="page-head">
        <div>
          <h1>系统设置</h1>
          <p>管理领域标签、定时热备、本地导出与云端 WebDAV 备份</p>
        </div>
        <div className="segmented" role="tablist" aria-label="系统设置分类">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'data'}
            className={tab === 'data' ? 'selected' : ''}
            onClick={() => selectTab('data')}
          >
            <Database />数据与备份
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'labels'}
            className={tab === 'labels' ? 'selected' : ''}
            onClick={() => selectTab('labels')}
          >
            <Tags />领域标签
          </button>
        </div>
      </header>
      <div className="settings-panel">
        {tab === 'labels' ? <LabelsPage embedded /> : <DataPage embedded />}
      </div>
    </section>
  );
}
