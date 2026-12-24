"""WorkNook's reversible settings journals, including v1/v2 backups."""
import os
import plistlib
import subprocess

import backend as b


def restore_legacy_timezone():
    journal = b.LIBRARY / 'timezone.json'
    if not journal.exists():
        return ''
    try:
        saved = b.read_json(journal, {})
        original = saved['original']
        current = os.readlink('/etc/localtime').split('/zoneinfo/')[-1]
        if current != original and current in (saved.get('applied'), saved.get('pending')):
            b.service('restore_legacy_timezone', timezone=original)
            if os.readlink('/etc/localtime').split('/zoneinfo/')[-1] != original:
                raise RuntimeError()
        journal.unlink()
        return ''
    except (OSError, KeyError, ValueError, RuntimeError):
        return '上次连接前的时区尚未恢复，请检查网络服务。'


def chrome_state():
    try:
        record = b.read_json(b.LIBRARY / 'chrome-language.json', None)
        if record is None:
            return 'off'
        return 'on' if record.get('enabled') else 'pending'
    except (ValueError, OSError, AttributeError):
        return 'pending'


def original_locale():
    result = subprocess.run(['/usr/bin/defaults', 'export', 'com.google.Chrome', '-'],
                            capture_output=True, timeout=5)
    if result.returncode:
        if b'does not exist' in result.stderr:
            return None
        raise RuntimeError('无法读取 Chrome 的界面语言。')
    languages = plistlib.loads(result.stdout).get('AppleLanguages')
    if languages is not None and (not isinstance(languages, list) or not all(isinstance(x, str) for x in languages)):
        raise ValueError('Chrome 界面语言格式无效。')
    return languages


def migrate_backup(files):
    backup = {}
    for entry in files:
        scopes = {}
        for key, value in entry['original'].items():
            scope, field = key.rsplit('.', 1)
            if field not in ('selected_languages', 'accept_languages') or scope not in ('intl', 'account_values.intl'):
                raise ValueError('旧版 Chrome 备份格式无效。')
            fields = scopes.setdefault('intl' if scope == 'intl' else 'account_intl', {})
            if value is not None:
                fields[field] = value
        backup[entry['folder']] = scopes
    return backup


def prepare_chrome_session_restore():
    # Chrome consumes this on startup. It skips the profile picker for a restart
    # and restores the open profiles even when the picker is enabled for normal launches.
    path = b.CHROME_ROOT / 'Local State'
    try:
        if path.is_symlink() or not path.is_file() or b.chrome_pids():
            return
        state = b.read_json(path, None)
        if not isinstance(state, dict):
            return
        was = state.setdefault('was', {})
        if isinstance(was, dict) and was.get('restarted') is not True:
            was['restarted'] = True
            b.put_json(path, state)
    except (OSError, ValueError):
        # The host still passes --restore-last-session if Local State is unavailable.
        pass


def chrome_language(enabled):
    journal = b.LIBRARY / 'chrome-language.json'
    saved = b.read_json(journal, None)
    if not enabled and saved is None:
        return
    if b.chrome_pids():
        raise RuntimeError('Chrome 仍在运行，请先正常退出。')
    if not b.chrome_profiles():
        raise RuntimeError('请先启动一次 Chrome 并正常退出。')
    if saved is None:
        saved = {'locale': original_locale(), 'enabled': False}
        b.put_json(journal, saved)
    if saved.get('files') and not b.CHROME_LANGUAGE_BACKUP.exists():
        b.put_json(b.CHROME_LANGUAGE_BACKUP, migrate_backup(saved['files']))
    # The native host handles a graceful quit and reopens the same application.
    before = original_locale()
    b.apply_chrome_language(enabled)
    if enabled:
        b.put_json(journal, {'enabled': True, 'locale': saved.get('locale')})
    else:
        target = saved.get('locale') if before == ['en-US'] else before
        if target is not None:
            subprocess.run(['/usr/bin/defaults', 'write', 'com.google.Chrome', 'AppleLanguages',
                            '-array', *target], check=True, capture_output=True, timeout=5)
        journal.unlink()
