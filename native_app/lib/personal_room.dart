import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'main.dart' show Api, apiBase;

class KhramPersonalRoomPage extends StatefulWidget {
  const KhramPersonalRoomPage({super.key});

  @override
  State<KhramPersonalRoomPage> createState() => _KhramPersonalRoomPageState();
}

class _KhramPersonalRoomPageState extends State<KhramPersonalRoomPage> {
  static const themes = <String, String>{
    'midnight': 'Полночь',
    'ocean': 'Океан',
    'aurora': 'Северное сияние',
    'sunset': 'Закат',
  };

  final emoji = TextEditingController(text: '✨');
  final headline = TextEditingController();
  final about = TextEditingController();
  final accent = TextEditingController(text: '#f59e0b');
  final pinEmoji = List.generate(4, (_) => TextEditingController());
  final pinTitle = List.generate(4, (_) => TextEditingController());
  final pinDetail = List.generate(4, (_) => TextEditingController());

  String theme = 'midnight';
  String visibility = 'private';
  bool loading = true;
  bool saving = false;
  String status = '';

  @override
  void initState() {
    super.initState();
    loadRoom();
  }

  @override
  void dispose() {
    emoji.dispose();
    headline.dispose();
    about.dispose();
    accent.dispose();
    for (final c in [...pinEmoji, ...pinTitle, ...pinDetail]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> loadRoom() async {
    setState(() { loading = true; status = ''; });
    try {
      final response = await Api.get('/api/room', auth: true);
      final value = Map<String, dynamic>.from((response['room'] as Map?) ?? {});
      if (!mounted) return;
      setState(() {
        emoji.text = value['emoji']?.toString() ?? '✨';
        headline.text = value['headline']?.toString() ?? '';
        about.text = value['about']?.toString() ?? '';
        theme = themes.containsKey(value['theme']) ? value['theme'] as String : 'midnight';
        accent.text = value['accent']?.toString() ?? '#f59e0b';
        visibility = value['visibility'] == 'public' ? 'public' : 'private';
        for (var i = 0; i < 4; i++) {
          final pins = value['pins'] is List ? value['pins'] as List : const [];
          final pin = i < pins.length && pins[i] is Map
              ? Map<String, dynamic>.from(pins[i] as Map)
              : <String, dynamic>{};
          pinEmoji[i].text = pin['emoji']?.toString() ?? '';
          pinTitle[i].text = pin['title']?.toString() ?? '';
          pinDetail[i].text = pin['detail']?.toString() ?? '';
        }
        loading = false;
      });
    } catch (e) {
      if (mounted) setState(() { loading = false; status = e.toString().replaceFirst('Exception: ', ''); });
    }
  }

  Color get accentColor {
    final value = accent.text.trim();
    if (RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(value)) {
      return Color(int.parse(value.substring(1), radix: 16) | 0xFF000000);
    }
    return const Color(0xFFF59E0B);
  }

  LinearGradient get roomGradient {
    switch (theme) {
      case 'ocean':
        return const LinearGradient(colors: [Color(0xFF082F49), Color(0xFF164E63)]);
      case 'aurora':
        return const LinearGradient(colors: [Color(0xFF172554), Color(0xFF312E81)]);
      case 'sunset':
        return const LinearGradient(colors: [Color(0xFF431407), Color(0xFF7C2D12)]);
      default:
        return const LinearGradient(colors: [Color(0xFF111827), Color(0xFF1F2937)]);
    }
  }

  Map<String, dynamic> roomPayload() {
    final pins = <Map<String, String>>[];
    for (var i = 0; i < 4; i++) {
      final title = pinTitle[i].text.trim();
      final detail = pinDetail[i].text.trim();
      if (title.isNotEmpty || detail.isNotEmpty) {
        pins.add({
          'emoji': pinEmoji[i].text.trim().isEmpty ? '✦' : pinEmoji[i].text.trim(),
          'title': title,
          'detail': detail,
        });
      }
    }
    return {
      'emoji': emoji.text.trim().isEmpty ? '✨' : emoji.text.trim(),
      'headline': headline.text.trim(),
      'about': about.text.trim(),
      'theme': theme,
      'accent': RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(accent.text.trim())
          ? accent.text.trim()
          : '#f59e0b',
      'visibility': visibility,
      'pins': pins,
    };
  }

  Future<void> saveRoom() async {
    if (saving) return;
    setState(() { saving = true; status = 'Сохраняем комнату…'; });
    try {
      final result = await Api.put('/api/room', roomPayload(), auth: true);
      final saved = Map<String, dynamic>.from((result['room'] as Map?) ?? {});
      if (!mounted) return;
      setState(() {
        visibility = saved['visibility'] == 'public' ? 'public' : 'private';
        status = visibility == 'public'
            ? 'Комната сохранена и опубликована.'
            : 'Комната сохранена. Она видна только тебе.';
      });
    } catch (e) {
      if (mounted) setState(() => status = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  Future<void> copyPublicLink() async {
    final uid = (await Api.get('/api/auth/me', auth: true))['user']?['uid']?.toString() ?? '';
    if (uid.isEmpty) {
      if (mounted) setState(() => status = 'Не удалось получить UID аккаунта.');
      return;
    }
    final link = Uri.parse('${apiBase.replaceFirst(RegExp(r'/+$'), '')}/room.html')
        .replace(queryParameters: {'uid': uid}).toString();
    await Clipboard.setData(ClipboardData(text: link));
    if (mounted) setState(() => status = 'Ссылка на комнату скопирована.');
  }

  Widget field(String label, TextEditingController controller, {int max = 100, int lines = 1, String? hint}) {
    return TextField(
      controller: controller,
      maxLength: max,
      maxLines: lines,
      decoration: InputDecoration(labelText: label, hintText: hint, counterText: ''),
      onChanged: (_) { if (mounted) setState(() {}); },
    );
  }

  @override
  Widget build(BuildContext context) {
    final uidName = 'Твоя комната';
    return Scaffold(
      appBar: AppBar(title: const Text('Моя личная комната')),
      body: loading
          ? const Center(child: CircularProgressIndicator())
          : ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Container(
                  padding: const EdgeInsets.all(22),
                  decoration: BoxDecoration(
                    gradient: roomGradient,
                    borderRadius: BorderRadius.circular(18),
                    border: Border.all(color: accentColor, width: 2),
                  ),
                  child: Column(children: [
                    Text(emoji.text.isEmpty ? '✨' : emoji.text, style: const TextStyle(fontSize: 38)),
                    Text(uidName, style: TextStyle(fontSize: 21, fontWeight: FontWeight.bold, color: accentColor)),
                    const SizedBox(height: 8),
                    Text(headline.text.isEmpty ? 'Добро пожаловать' : headline.text,
                        textAlign: TextAlign.center, style: const TextStyle(fontSize: 17)),
                    const SizedBox(height: 6),
                    Text(about.text.isEmpty ? 'Здесь появится твоё описание.' : about.text,
                        textAlign: TextAlign.center, style: const TextStyle(color: Colors.white70)),
                  ]),
                ),
                const SizedBox(height: 18),
                const Text('Оформление комнаты', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                const SizedBox(height: 10),
                field('Символ комнаты', emoji, max: 8, hint: '✨'),
                const SizedBox(height: 10),
                field('Заголовок', headline, max: 48, hint: 'Добро пожаловать в мой мир'),
                const SizedBox(height: 10),
                field('Описание', about, max: 280, lines: 3, hint: 'Немного о себе'),
                const SizedBox(height: 10),
                DropdownButtonFormField<String>(
                  value: theme,
                  decoration: const InputDecoration(labelText: 'Тема'),
                  items: themes.entries.map((e) => DropdownMenuItem(value: e.key, child: Text(e.value))).toList(),
                  onChanged: (v) { if (v != null) setState(() => theme = v); },
                ),
                const SizedBox(height: 10),
                field('Акцентный цвет (HEX)', accent, max: 7, hint: '#f59e0b'),
                const SizedBox(height: 10),
                DropdownButtonFormField<String>(
                  value: visibility,
                  decoration: const InputDecoration(labelText: 'Видимость'),
                  items: const [
                    DropdownMenuItem(value: 'private', child: Text('Только я')),
                    DropdownMenuItem(value: 'public', child: Text('Публичная — доступна по ссылке')),
                  ],
                  onChanged: (v) { if (v != null) setState(() => visibility = v); },
                ),
                const SizedBox(height: 20),
                const Text('Мои карточки', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                const SizedBox(height: 6),
                const Text('До четырёх карточек с названием и коротким описанием.',
                    style: TextStyle(color: Colors.white60, fontSize: 12)),
                for (var i = 0; i < 4; i++) ...[
                  const SizedBox(height: 10),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Column(children: [
                        TextField(controller: pinEmoji[i], maxLength: 4,
                            decoration: const InputDecoration(labelText: 'Символ', counterText: '')),
                        const SizedBox(height: 8),
                        TextField(controller: pinTitle[i], maxLength: 36,
                            decoration: const InputDecoration(labelText: 'Название', counterText: '')),
                        const SizedBox(height: 8),
                        TextField(controller: pinDetail[i], maxLength: 90,
                            decoration: const InputDecoration(labelText: 'Описание', counterText: '')),
                      ]),
                    ),
                  ),
                ],
                const SizedBox(height: 14),
                FilledButton.icon(
                  onPressed: saving ? null : saveRoom,
                  icon: saving ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                      : const Icon(Icons.save_outlined),
                  label: Text(saving ? 'Сохраняем…' : 'Сохранить комнату'),
                ),
                if (visibility == 'public') ...[
                  const SizedBox(height: 8),
                  OutlinedButton.icon(
                    onPressed: copyPublicLink,
                    icon: const Icon(Icons.link),
                    label: const Text('Скопировать ссылку на комнату'),
                  ),
                ],
                if (status.isNotEmpty) ...[
                  const SizedBox(height: 10),
                  Text(status, style: const TextStyle(color: Colors.white70)),
                ],
              ],
            ),
    );
  }
}
