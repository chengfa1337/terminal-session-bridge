"""Run with python -B tests/test_first_contact.py on Windows."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import xia_first_contact as bridge

ID = '12345678-1234-1234-1234-123456789abc'


class ComposerTests(unittest.TestCase):
    def test_live_release_wins_even_if_the_pinned_release_is_gone(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'Xia'
            versions = root / 'versions'
            old = versions / 'old' / 'Xia-ctl.exe'
            current = versions / 'running'
            unused = versions / 'newer-on-disk'
            for folder in [old.parent, current, unused]:
                folder.mkdir(parents=True)
                (folder / 'Xia-ctl.exe').touch()
                (folder / 'Xia-daemon.exe').touch()
            for config in [{'xia':str(old)}, {'xiaRoot':str(root)}]:
                ctl = bridge.live_controller(bridge.configured_root(config), current / 'Xia-daemon.exe')
                self.assertEqual(ctl, current / 'Xia-ctl.exe')
                self.assertTrue(bridge.trusted_wrapper(str(old), ctl))
                self.assertFalse(bridge.trusted_wrapper(str(Path(tmp)/'foreign'/'Xia-ctl.exe'), ctl))
            old.unlink()
            self.assertEqual(bridge.live_controller(bridge.configured_root({'xia':str(old)}),
                                                    current/'Xia-daemon.exe'), current/'Xia-ctl.exe')
            with self.assertRaises(bridge.Unavailable):
                bridge.live_controller(Path(tmp)/'foreign', current/'Xia-daemon.exe')

    def test_portable_install_is_confined_to_selected_root(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            daemon = root / 'Xia-daemon.exe'
            ctl = root / 'Xia-ctl.exe'
            daemon.touch()
            ctl.touch()
            self.assertEqual(bridge.live_controller(root, daemon), ctl)
            with self.assertRaises(bridge.Unavailable):
                bridge.live_controller(root, ctl)

    def screen(self, client, rows, cursor, col=2, **extra):
        metadata = dict(cursor_visible=True, cursor_row=cursor, cursor_col=col,
                        display_offset=0, **extra)
        with patch.object(bridge, 'run', side_effect=[json.dumps(metadata), '\n'.join(rows)]):
            return bridge.composer('ctl', 1, ID, client)

    def test_codex_draft_and_footer_belong_to_target(self):
        rows = ['› my draft', '', '  '+ID+' · Codex']
        draft, at_start = self.screen('codex', rows, 0, 10, codex_input_bounds=[0,1,2])
        self.assertEqual(draft, 'my draft')
        self.assertFalse(at_start)
        rows[-1] = '  87654321-1234-1234-1234-123456789abc · Codex'
        with self.assertRaises(bridge.Unavailable):
            self.screen('codex', rows, 0, codex_input_bounds=[0,1,2])

    def test_agy_multiline_paste_hides_shortcuts_but_is_still_the_composer(self):
        rule = '─' * 60
        rows = [rule,'> 来自 Codex 的消息','','  第二行',rule,'auto · Gemini · medium']
        draft, at_start = self.screen('agy', rows, 3, 8)
        self.assertTrue(draft.startswith('来自 Codex 的消息'))
        self.assertFalse(at_start)
        rows[-1] = 'Allow once?  Enter to confirm'
        with self.assertRaises(bridge.Unavailable):
            self.screen('agy', rows, 3, 8)

    def test_interleaved_edit_does_not_refresh_the_stamp_and_press_enter(self):
        guard = object.__new__(bridge.GuardedComposer)
        guard.stamp, guard.revision = b'initial', 10
        with patch.object(guard, '_request', side_effect=[(b'after-paste',11),bridge.Unavailable()]) as request:
            guard.paste_message('来自 CC 的消息')
            with self.assertRaises(bridge.Unavailable):
                guard.submit_paste()
        self.assertEqual(request.call_count, 2)
        self.assertEqual(request.call_args.args, (20, b'after-paste' + bridge.blob(b'\r')))

    def test_existing_session_and_nonplain_launch_never_enter_the_terminal(self):
        with tempfile.TemporaryDirectory() as temp:
            ctl = Path(temp)/'Xia-ctl.exe'
            ctl.touch()
            config = {'xia': str(ctl), 'windowsSid': 'S-1-5-21-123'}
            for live in ([], [{'session_id':ID}]):
                with patch.dict(bridge.os.environ, {'XIA_PIPE':'','HORIZYN_WIN_PIPE':''}), \
                     patch.object(bridge, 'sessions', return_value=iter(live)), \
                     patch.object(bridge, 'plain_agy_launch', return_value=False), \
                     patch.object(bridge, 'target') as target:
                    self.assertEqual(bridge.first_contact(config,'agy',None,None,newborn_pid=32),'existing')
                    target.assert_not_called()


if __name__ == '__main__':
    unittest.main()
