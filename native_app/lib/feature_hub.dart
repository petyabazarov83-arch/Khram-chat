import 'dart:convert';
import 'package:flutter/services.dart';
import 'package:flutter/material.dart';
import 'main.dart' show Api, apiBase;
import 'package:http/http.dart' as http;
import 'package:file_picker/file_picker.dart';

class KhramFeatureHub extends StatefulWidget {
  const KhramFeatureHub({super.key, required this.targetUid, required this.isGroup, required this.chatName});
  final String targetUid;
  final bool isGroup;
  final String chatName;
  @override
  State<KhramFeatureHub> createState() => _KhramFeatureHubState();
}

class _KhramFeatureHubState extends State<KhramFeatureHub> {
  int tab = 0;
  int? selectedAnswer;
  bool loading = true, busy = false;
  String? error;
  Map<String, dynamic> data = {};
  static const labels = ['Общая доска', 'Летопись', 'Послания во времени', 'Викторина', 'Атмосфера'];
  String get chatQuery => '?isGroup=${widget.isGroup}';
  String get chatPath => '/${Uri.encodeComponent(widget.targetUid)}$chatQuery';

  @override
  void initState() { super.initState(); load(); }

  Future<void> load() async {
    setState(() { loading = true; error = null; });
    try {
      Map<String, dynamic> result;
      switch (tab) {
        case 0: result = await Api.get('/api/boards$chatPath', auth: true); break;
        case 1: result = await Api.get('/api/chronicle$chatPath', auth: true); break;
        case 2: result = await Api.get('/api/capsules?targetUid=${Uri.encodeQueryComponent(widget.targetUid)}&isGroup=${widget.isGroup}', auth: true); break;
        case 3: result = await Api.get('/api/games$chatPath', auth: true); break;
        default: result = await Api.get('/api/chat-preferences/${Uri.encodeComponent(widget.targetUid)}$chatQuery', auth: true); break;
      }
      if (mounted) setState(() { data = result; loading = false; });
    } catch (e) {
      if (mounted) setState(() { error = e.toString().replaceFirst('Exception: ', ''); loading = false; });
    }
  }

  Future<void> mutate(Future<void> Function() action) async {
    if (busy) return;
    setState(() => busy = true);
    try { await action(); await load(); }
    catch (e) { if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', '')))); }
    finally { if (mounted) setState(() => busy = false); }
  }

  Future<void> addBoardItem() async {
    final title = TextEditingController(), detail = TextEditingController();
    final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: const Text('Новая карточка'),
      content: Column(mainAxisSize: MainAxisSize.min, children: [
        TextField(controller: title, maxLength: 100, decoration: const InputDecoration(labelText: 'Название')),
        TextField(controller: detail, maxLength: 240, decoration: const InputDecoration(labelText: 'Описание')),
      ]),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отмена')),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Добавить'))],
    ));
    if (ok == true && title.text.trim().isNotEmpty) {
      await mutate(() async { await Api.post('/api/boards$chatPath', {'title': title.text.trim(), 'detail': detail.text.trim(), 'emoji': '📌'}, auth: true); });
    }
    title.dispose(); detail.dispose();
  }

  Future<void> addChronicle() async {
    final title = TextEditingController(), detail = TextEditingController();
    final now = DateTime.now();
    final date = '${now.year.toString().padLeft(4,'0')}-${now.month.toString().padLeft(2,'0')}-${now.day.toString().padLeft(2,'0')}';
    final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: const Text('Запись в летопись'),
      content: Column(mainAxisSize: MainAxisSize.min, children: [
        TextField(controller: title, maxLength: 100, decoration: const InputDecoration(labelText: 'Событие')),
        TextField(controller: detail, maxLength: 400, decoration: const InputDecoration(labelText: 'Подробности')),
        Text('Дата: $date', style: const TextStyle(color: Colors.white60)),
      ]),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отмена')),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Сохранить'))],
    ));
    if (ok == true && title.text.trim().isNotEmpty) {
      await mutate(() async { await Api.post('/api/chronicle$chatPath', {'title': title.text.trim(), 'detail': detail.text.trim(), 'emoji': '📖', 'kind': 'memory', 'eventDate': date}, auth: true); });
    }
    title.dispose(); detail.dispose();
  }

  Future<void> addCapsule() async {
    final content = TextEditingController();
    final openAt = DateTime.now().add(const Duration(days: 1));
    final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: const Text('Послание во времени'),
      content: Column(mainAxisSize: MainAxisSize.min, children: [
        TextField(controller: content, maxLength: 2000, maxLines: 4, decoration: const InputDecoration(labelText: 'Текст послания')),
        Text('Откроется: ${openAt.toLocal()}'),
      ]),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отмена')),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Запланировать'))],
    ));
    if (ok == true && content.text.trim().isNotEmpty) {
      await mutate(() async { await Api.post('/api/capsules', {'targetUid': widget.targetUid, 'isGroup': widget.isGroup, 'content': content.text.trim(), 'openAt': openAt.toUtc().toIso8601String()}, auth: true); });
    }
    content.dispose();
  }

  Future<void> startGame() async {
    await mutate(() async { await Api.post('/api/games$chatPath', {}, auth: true); });
  }

  Future<void> answerGame(String gameId) async {
    final answer = selectedAnswer;
    if (answer == null) return;
    await mutate(() async {
      final result = await Api.post('/api/games/${Uri.encodeComponent(widget.targetUid)}/${Uri.encodeComponent(gameId)}/answer$chatQuery', {'answerIndex': answer}, auth: true);
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(result['correct'] == true ? 'Верно! 🎉' : 'Ответ принят.')));
      selectedAnswer = null;
    });
  }

  Future<void> finishGame(String gameId) async {
    await mutate(() async {
      await Api.post('/api/games/${Uri.encodeComponent(widget.targetUid)}/${Uri.encodeComponent(gameId)}/finish$chatQuery', {}, auth: true);
    });
  }

  Future<void> saveAtmosphere(String value) async {
    await mutate(() async { await Api.put('/api/chat-preferences/${Uri.encodeComponent(widget.targetUid)}$chatQuery', {'atmosphere': value}, auth: true); });
  }

  Widget actionButton(String text, VoidCallback action) => FilledButton.icon(
    onPressed: busy ? null : action, icon: const Icon(Icons.add), label: Text(text));

  @override
  Widget build(BuildContext context) {
    final items = switch (tab) {
      0 => (data['items'] as List? ?? const []).whereType<Map>().toList(),
      1 => (data['entries'] as List? ?? const []).whereType<Map>().toList(),
      2 => (data['capsules'] as List? ?? const []).whereType<Map>().toList(),
      _ => <Map>[],
    };
    return Scaffold(
      appBar: AppBar(title: Text(widget.chatName, maxLines: 1, overflow: TextOverflow.ellipsis),
        actions: [IconButton(onPressed: load, icon: const Icon(Icons.refresh))]),
      body: Column(children: [
        SizedBox(height: 58, child: ListView(scrollDirection: Axis.horizontal, children: [
          for (var i = 0; i < labels.length; i++)
            Padding(padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 8),
              child: ChoiceChip(label: Text(labels[i]), selected: tab == i, onSelected: (_) { setState(() => tab = i); load(); })),
        ])),
        const Divider(height: 1),
        Expanded(child: loading ? const Center(child: CircularProgressIndicator())
          : error != null ? Center(child: Padding(padding: const EdgeInsets.all(24), child: Column(mainAxisSize: MainAxisSize.min, children: [
              Text(error!, textAlign: TextAlign.center), const SizedBox(height: 12), OutlinedButton(onPressed: load, child: const Text('Повторить')),
            ])))
          : _content(items)),
      ]),
    );
  }

  Widget _content(List<Map> items) {
    if (tab == 4) {
      final current = (data['preferences'] as Map?)?['atmosphere']?.toString() ?? 'classic';
      const options = {'classic':'Классика','ocean':'Океан','aurora':'Северное сияние','sunset':'Закат','forest':'Лес'};
      return ListView(padding: const EdgeInsets.all(16), children: [
        const Text('Общее оформление чата', style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold)),
        const SizedBox(height: 12),
        for (final entry in options.entries)
          RadioListTile<String>(value: entry.key, groupValue: current, title: Text(entry.value),
            onChanged: busy ? null : (v) { if (v != null) saveAtmosphere(v); }),
      ]);
    }
    if (tab == 3) {
      final game = data['game'] as Map?;
      if (game == null) return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
        const Text('В этом чате пока нет викторины.'), const SizedBox(height: 12), actionButton('Начать викторину', startGame),
      ]));
      final options = (game['options'] as List? ?? const []).map((e) => e.toString()).toList();
      final gameId = game['id']?.toString() ?? '';
      final alreadyAnswered = game['myAnswer'] != null;
      return ListView(padding: const EdgeInsets.all(18), children: [
        Text(game['question']?.toString() ?? 'Викторина', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold)),
        const SizedBox(height: 12),
        if (game['status'] == 'active' && !alreadyAnswered)
          ...List.generate(options.length, (i) => RadioListTile<int>(
            value: i, groupValue: selectedAnswer, title: Text(options[i]),
            onChanged: busy ? null : (v) => setState(() => selectedAnswer = v),
          )),
        if (alreadyAnswered) const ListTile(leading: Icon(Icons.check_circle_outline), title: Text('Твой ответ уже принят')),
        if (game['status'] == 'active' && !alreadyAnswered)
          FilledButton(onPressed: busy || selectedAnswer == null ? null : () => answerGame(gameId), child: const Text('Ответить')),
        Text('Ответов: ${game['answerCount'] ?? 0} · Статус: ${game['status'] ?? ''}'),
        const SizedBox(height: 14),
        const Text('Результаты', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
        const SizedBox(height: 6),
        ...((game['scores'] as List? ?? const []).whereType<Map>().isEmpty
          ? [const ListTile(dense: true, leading: Icon(Icons.emoji_events_outlined), title: Text('Пока нет результатов'))]
          : (game['scores'] as List).whereType<Map>().map((score) => ListTile(
              dense: true,
              leading: const Icon(Icons.emoji_events_outlined, color: Colors.amber),
              title: Text(score['name']?.toString() ?? 'Участник'),
              trailing: Text('${score['score'] ?? 0} очк.', style: const TextStyle(fontWeight: FontWeight.bold)),
            ))),
        if (game['status'] == 'finished') ...[
          const SizedBox(height: 8),
          Builder(builder: (_) {
            final correct = game['correctIndex'];
            final correctIndex = correct is int ? correct : int.tryParse(correct?.toString() ?? '');
            final answer = correctIndex != null && correctIndex >= 0 && correctIndex < options.length
                ? options[correctIndex] : 'Ответ не указан';
            return Text('Правильный ответ: $answer', style: const TextStyle(color: Colors.greenAccent, fontWeight: FontWeight.w600));
          }),
          const SizedBox(height: 12),
          actionButton('Следующий вопрос', startGame),
        ],
        if (game['status'] == 'active' && game['canFinish'] == true)
          OutlinedButton(onPressed: busy ? null : () => finishGame(gameId), child: const Text('Завершить викторину')),
      ]);
    }
    return ListView(padding: const EdgeInsets.all(16), children: [
      if (tab == 0) actionButton('Добавить карточку', addBoardItem),
      if (tab == 1) actionButton('Добавить запись', addChronicle),
      if (tab == 2) actionButton('Создать послание', addCapsule),
      const SizedBox(height: 12),
      if (items.isEmpty) const Padding(padding: EdgeInsets.all(24), child: Text('Пока здесь пусто.', textAlign: TextAlign.center)),
      for (final item in items)
        Card(child: ListTile(
          leading: Text(item['emoji']?.toString() ?? (tab == 0 ? '📌' : tab == 1 ? '📖' : '✉️'), style: const TextStyle(fontSize: 24)),
          title: Text(item['title']?.toString() ?? item['content']?.toString() ?? 'Послание'),
          subtitle: Text(item['detail']?.toString() ?? (item['open_at'] ?? item['eventDate'] ?? '').toString()),
          isThreeLine: true,
          trailing: PopupMenuButton<String>(
            tooltip: 'Действия',
            onSelected: (action) => mutate(() async {
              final id = item['id']?.toString() ?? '';
              if (id.isEmpty) return;
              if (action == 'toggle' && tab == 0) {
                await Api.patch('/api/boards/${Uri.encodeComponent(widget.targetUid)}/${Uri.encodeComponent(id)}$chatQuery',
                  {'done': item['done'] != true}, auth: true);
              } else if (action == 'delete' && tab == 0) {
                await Api.delete('/api/boards/${Uri.encodeComponent(widget.targetUid)}/${Uri.encodeComponent(id)}$chatQuery', auth: true);
              } else if (action == 'delete' && tab == 1) {
                await Api.delete('/api/chronicle/${Uri.encodeComponent(widget.targetUid)}/${Uri.encodeComponent(id)}$chatQuery', auth: true);
              } else if (action == 'delete' && tab == 2) {
                await Api.delete('/api/capsules/${Uri.encodeComponent(id)}', auth: true);
              }
            }),
            itemBuilder: (_) => [
              if (tab == 0) PopupMenuItem(
                value: 'toggle',
                child: Text(item['done'] == true ? 'Вернуть в работу' : 'Отметить выполненным'),
              ),
              const PopupMenuItem(value: 'delete', child: Text('Удалить / отменить')),
            ],
          ),
        )),
    ]);
  }
}


class KhramPersonalRoomPage extends StatefulWidget {
  const KhramPersonalRoomPage({super.key});
  @override
  State<KhramPersonalRoomPage> createState() => _KhramPersonalRoomPageState();
}

class _KhramPersonalRoomPageState extends State<KhramPersonalRoomPage> {
  final emoji = TextEditingController(text: '✨');
  final headline = TextEditingController();
  final about = TextEditingController();
  final accent = TextEditingController(text: '#f59e0b');
  final pinTitles = List.generate(4, (_) => TextEditingController());
  final pinDetails = List.generate(4, (_) => TextEditingController());
  final pinEmojis = List.generate(4, (_) => TextEditingController(text: '✦'));
  String theme = 'midnight', visibility = 'private';
  bool loading = true, saving = false;
  String? error;

  @override
  void initState() { super.initState(); load(); }

  Future<void> load() async {
    setState(() { loading = true; error = null; });
    try {
      final result = await Api.get('/api/room', auth: true);
      final room = Map<String, dynamic>.from(result['room'] as Map? ?? {});
      emoji.text = room['emoji']?.toString() ?? '✨';
      headline.text = room['headline']?.toString() ?? '';
      about.text = room['about']?.toString() ?? '';
      accent.text = room['accent']?.toString() ?? '#f59e0b';
      theme = room['theme']?.toString() ?? 'midnight';
      visibility = room['visibility']?.toString() == 'public' ? 'public' : 'private';
      final pins = (room['pins'] as List? ?? const []).whereType<Map>().toList();
      for (var i = 0; i < 4; i++) {
        final pin = i < pins.length ? pins[i] : <String, dynamic>{};
        pinEmojis[i].text = pin['emoji']?.toString() ?? '✦';
        pinTitles[i].text = pin['title']?.toString() ?? '';
        pinDetails[i].text = pin['detail']?.toString() ?? '';
      }
      if (mounted) setState(() => loading = false);
    } catch (e) { if (mounted) setState(() { error = e.toString().replaceFirst('Exception: ', ''); loading = false; }); }
  }

  Future<void> save() async {
    setState(() => saving = true);
    try {
      final pins = <Map<String, String>>[];
      for (var i = 0; i < 4; i++) {
        if (pinTitles[i].text.trim().isNotEmpty || pinDetails[i].text.trim().isNotEmpty) {
          pins.add({'emoji': pinEmojis[i].text.trim(), 'title': pinTitles[i].text.trim(), 'detail': pinDetails[i].text.trim()});
        }
      }
      await Api.put('/api/room', {
        'emoji': emoji.text.trim(), 'headline': headline.text.trim(), 'about': about.text.trim(),
        'accent': accent.text.trim(), 'theme': theme, 'visibility': visibility, 'pins': pins,
      }, auth: true);
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Личная комната сохранена')));
    } catch (e) { if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', '')))); }
    finally { if (mounted) setState(() => saving = false); }
  }

  Color get roomAccent {
    final value = accent.text.trim();
    if (RegExp(r'^#[0-9a-fA-F]{6}
    appBar: AppBar(title: const Text('Личная комната'), actions: [IconButton(onPressed: load, icon: const Icon(Icons.refresh))]),
    body: loading ? const Center(child: CircularProgressIndicator())
      : error != null ? Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(error!, textAlign: TextAlign.center)))
      : ListView(padding: const EdgeInsets.all(18), children: [
        const Text('Твоё пространство в ХРАМе', style: TextStyle(fontSize: 21, fontWeight: FontWeight.bold)),
        const SizedBox(height: 12),
        TextField(controller: emoji, maxLength: 4, decoration: const InputDecoration(labelText: 'Символ комнаты'),
          onChanged: (_) => setState(() {})),
        TextField(controller: headline, maxLength: 48, decoration: const InputDecoration(labelText: 'Заголовок'),
          onChanged: (_) => setState(() {})),
        TextField(controller: about, maxLength: 280, maxLines: 3, decoration: const InputDecoration(labelText: 'О себе'),
          onChanged: (_) => setState(() {})),
        const SizedBox(height: 8),
        DropdownButtonFormField<String>(value: theme, decoration: const InputDecoration(labelText: 'Оформление'),
          items: const [
            DropdownMenuItem(value: 'midnight', child: Text('Полночь')),
            DropdownMenuItem(value: 'ocean', child: Text('Океан')),
            DropdownMenuItem(value: 'aurora', child: Text('Северное сияние')),
            DropdownMenuItem(value: 'sunset', child: Text('Закат')),
          ], onChanged: saving ? null : (v) { if (v != null) setState(() => theme = v); }),
        TextField(controller: accent, decoration: const InputDecoration(labelText: 'Акцентный цвет (#RRGGBB)'), onChanged: (_) => setState(() {})),
        DropdownButtonFormField<String>(value: visibility, decoration: const InputDecoration(labelText: 'Кто видит комнату'),
          items: const [
            DropdownMenuItem(value: 'private', child: Text('Только я')),
            DropdownMenuItem(value: 'public', child: Text('Публичная по ссылке')),
          ], onChanged: saving ? null : (v) { if (v != null) setState(() => visibility = v); }),
        const SizedBox(height: 18),
        const Text('Карточки комнаты', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
        for (var i = 0; i < 4; i++) Card(child: Padding(padding: const EdgeInsets.all(12), child: Column(children: [
          TextField(controller: pinEmojis[i], maxLength: 4, decoration: const InputDecoration(labelText: 'Символ')),
          TextField(controller: pinTitles[i], maxLength: 36, decoration: const InputDecoration(labelText: 'Название карточки')),
          TextField(controller: pinDetails[i], maxLength: 90, decoration: const InputDecoration(labelText: 'Описание')),
        ]))),
        const SizedBox(height: 12),
        Container(
          padding: const EdgeInsets.all(22),
          decoration: BoxDecoration(
            gradient: roomBackground,
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: roomAccent, width: 2),
          ),
          child: Column(children: [
            Text(emoji.text.trim().isEmpty ? '✨' : emoji.text.trim(), style: const TextStyle(fontSize: 38)),
            Text('Твоя комната', style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold, color: roomAccent)),
            const SizedBox(height: 8),
            Text(headline.text.trim().isEmpty ? 'Добро пожаловать' : headline.text.trim(),
              textAlign: TextAlign.center, style: const TextStyle(fontSize: 17, color: Colors.white)),
            const SizedBox(height: 6),
            Text(about.text.trim().isEmpty ? 'Здесь появится твоё описание.' : about.text.trim(),
              textAlign: TextAlign.center, style: const TextStyle(color: Colors.white70)),
          ]),
        ),
        const SizedBox(height: 12),
        FilledButton.icon(onPressed: saving ? null : save, icon: const Icon(Icons.save), label: Text(saving ? 'Сохраняем…' : 'Сохранить комнату')),
        if (visibility == 'public') ...[
          const SizedBox(height: 8),
          OutlinedButton.icon(onPressed: copyPublicRoomLink,
            icon: const Icon(Icons.link), label: const Text('Скопировать ссылку на комнату')),
        ],
      ]),
  );
}


class KhramMediaPicker extends StatefulWidget {
  const KhramMediaPicker({super.key});
  @override
  State<KhramMediaPicker> createState() => _KhramMediaPickerState();
}

class _KhramMediaPickerState extends State<KhramMediaPicker> {
  int tab = 0;
  bool loading = false;
  String? error;
  String apiKey = '';
  final query = TextEditingController();
  final stickerName = TextEditingController();
  List<Map<String, dynamic>> gifs = [], stickers = [];

  @override
  void initState() { super.initState(); loadGifs(''); loadStickers(); }

  Future<String> getGiphyKey() async {
    if (apiKey.isNotEmpty) return apiKey;
    final result = await Api.get('/api/gif/config', auth: true);
    if (result['enabled'] != true || result['apiKey'] == null) throw Exception(result['error'] ?? 'Каталог GIF не настроен.');
    apiKey = result['apiKey'].toString();
    return apiKey;
  }

  Future<void> loadGifs(String search) async {
    setState(() { loading = true; error = null; });
    try {
      final key = await getGiphyKey();
      final endpoint = search.trim().isEmpty ? '/v1/gifs/trending' : '/v1/gifs/search';
      final uri = Uri.https('api.giphy.com', endpoint, {
        'api_key': key, 'rating': 'g', 'lang': 'ru', 'limit': '24',
        if (search.trim().isNotEmpty) 'q': search.trim().substring(0, search.trim().length > 50 ? 50 : search.trim().length),
      });
      final response = await http.get(uri, headers: {'Accept': 'application/json'}).timeout(const Duration(seconds: 20));
      final payload = jsonDecode(response.body) as Map;
      if (response.statusCode < 200 || response.statusCode >= 300) throw Exception('GIPHY временно недоступен.');
      gifs = (payload['data'] as List? ?? const []).whereType<Map>().map((item) {
        final images = item['images'] as Map? ?? {};
        final preview = images['fixed_width_small'] as Map? ?? images['preview_gif'] as Map? ?? {};
        final original = images['original'] as Map? ?? images['downsized'] as Map? ?? {};
        return <String, dynamic>{
          'id': item['id']?.toString() ?? '',
          'preview': preview['url']?.toString() ?? '',
          'url': original['url']?.toString() ?? '',
        };
      }).where((item) => item['preview'].toString().startsWith('https://media') && item['url'].toString().startsWith('https://media')).toList();
      if (mounted) setState(() => loading = false);
    } catch (e) { if (mounted) setState(() { error = e.toString().replaceFirst('Exception: ', ''); loading = false; }); }
  }

  Future<void> loadStickers() async {
    try {
      final result = await Api.get('/api/stickers', auth: true);
      stickers = (result['stickers'] as List? ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
      if (mounted) setState(() {});
    } catch (e) { if (mounted) setState(() => error = e.toString().replaceFirst('Exception: ', '')); }
  }

  Future<void> addSticker() async {
    try {
      final picked = await FilePicker.platform.pickFiles(type: FileType.image, withData: true);
      if (picked == null || picked.files.isEmpty) return;
      final file = picked.files.single;
      final bytes = file.bytes;
      final ext = (file.extension ?? '').toLowerCase();
      final mime = switch (ext) { 'png' => 'image/png', 'jpg' || 'jpeg' => 'image/jpeg', 'gif' => 'image/gif', 'webp' => 'image/webp', _ => '' };
      if (bytes == null || bytes.isEmpty || mime.isEmpty || bytes.length > 512 * 1024) {
        throw Exception('Нужен PNG, JPG, GIF или WebP размером до 512 КБ.');
      }
      await Api.uploadSticker(stickerName.text.trim().isEmpty ? 'Мой стикер' : stickerName.text.trim(), file.name, mime, bytes);
      stickerName.clear();
      await loadStickers();
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Стикер добавлен')));
    } catch (e) { if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', '')))); }
  }

  void chooseGif(Map<String, dynamic> item) {
    Navigator.pop(context, {'type': 'gif', 'content': item['url'], 'fileName': 'GIF', 'fileType': 'image/gif', 'fileSize': 0});
  }

  void chooseSticker(Map<String, dynamic> item) {
    final path = item['imageUrl']?.toString() ?? '';
    Navigator.pop(context, {'type': 'file', 'content': apiBase + path, 'fileName': item['name']?.toString() ?? 'Стикер',
      'fileType': item['mimeType']?.toString() ?? 'image/png', 'fileSize': 0, 'isSticker': true});
  }

  Future<void> deleteSticker(String id) async {
    try { await Api.delete('/api/stickers/${Uri.encodeComponent(id)}', auth: true); await loadStickers(); }
    catch (e) { if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', '')))); }
  }

  @override
  void dispose() { query.dispose(); stickerName.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('GIF и стикеры')),
    body: Column(children: [
      Padding(padding: const EdgeInsets.all(8), child: SegmentedButton<int>(
        segments: const [ButtonSegment(value: 0, label: Text('GIF')), ButtonSegment(value: 1, label: Text('Мои стикеры'))],
        selected: {tab}, onSelectionChanged: (v) { setState(() => tab = v.first); if (tab == 0 && gifs.isEmpty) loadGifs(''); if (tab == 1) loadStickers(); },
      )),
      if (tab == 0) Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: Row(children: [
        Expanded(child: TextField(controller: query, decoration: const InputDecoration(hintText: 'Найти GIF…'), onSubmitted: loadGifs)),
        IconButton(onPressed: () => loadGifs(query.text), icon: const Icon(Icons.search)),
      ])),
      if (tab == 1) Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: Row(children: [
        Expanded(child: TextField(controller: stickerName, maxLength: 40, decoration: const InputDecoration(hintText: 'Название нового стикера'))),
        IconButton(onPressed: addSticker, icon: const Icon(Icons.add_photo_alternate)),
      ])),
      if (loading) const LinearProgressIndicator(),
      if (error != null) Padding(padding: const EdgeInsets.all(10), child: Text(error!, style: const TextStyle(color: Colors.redAccent))),
      Expanded(child: tab == 0
        ? GridView.builder(padding: const EdgeInsets.all(10), gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 3, crossAxisSpacing: 8, mainAxisSpacing: 8),
            itemCount: gifs.length, itemBuilder: (_, i) => InkWell(onTap: () => chooseGif(gifs[i]), child: Image.network(gifs[i]['preview'].toString(), fit: BoxFit.cover)))
        : GridView.builder(padding: const EdgeInsets.all(10), gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 3, crossAxisSpacing: 8, mainAxisSpacing: 8),
            itemCount: stickers.length, itemBuilder: (_, i) {
              final sticker = stickers[i];
              final url = apiBase + (sticker['imageUrl']?.toString() ?? '');
              return GestureDetector(onTap: () => chooseSticker(sticker), onLongPress: () => deleteSticker(sticker['id'].toString()),
                child: Image.network(url, fit: BoxFit.contain, errorBuilder: (_, __, ___) => const Icon(Icons.broken_image)));
            })),
    ]),
  );
}
).hasMatch(value)) {
      return Color(int.parse(value.substring(1), radix: 16) | 0xFF000000);
    }
    return const Color(0xFFF59E0B);
  }

  LinearGradient get roomBackground {
    switch (theme) {
      case 'ocean': return const LinearGradient(colors: [Color(0xFF082F49), Color(0xFF164E63)]);
      case 'aurora': return const LinearGradient(colors: [Color(0xFF172554), Color(0xFF312E81)]);
      case 'sunset': return const LinearGradient(colors: [Color(0xFF431407), Color(0xFF7C2D12)]);
      default: return const LinearGradient(colors: [Color(0xFF111827), Color(0xFF1F2937)]);
    }
  }

  Future<void> copyPublicRoomLink() async {
    try {
      final me = await Api.get('/api/auth/me', auth: true);
      final user = me['user'] as Map?;
      final uid = user?['uid']?.toString() ?? '';
      if (uid.isEmpty) throw Exception('Не удалось получить UID аккаунта.');
      final link = Uri.parse('${apiBase.replaceFirst(RegExp(r'/+
    appBar: AppBar(title: const Text('Личная комната'), actions: [IconButton(onPressed: load, icon: const Icon(Icons.refresh))]),
    body: loading ? const Center(child: CircularProgressIndicator())
      : error != null ? Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(error!, textAlign: TextAlign.center)))
      : ListView(padding: const EdgeInsets.all(18), children: [
        const Text('Твоё пространство в ХРАМе', style: TextStyle(fontSize: 21, fontWeight: FontWeight.bold)),
        const SizedBox(height: 12),
        TextField(controller: emoji, maxLength: 4, decoration: const InputDecoration(labelText: 'Символ комнаты')),
        TextField(controller: headline, maxLength: 48, decoration: const InputDecoration(labelText: 'Заголовок')),
        TextField(controller: about, maxLength: 280, maxLines: 3, decoration: const InputDecoration(labelText: 'О себе')),
        const SizedBox(height: 8),
        DropdownButtonFormField<String>(value: theme, decoration: const InputDecoration(labelText: 'Оформление'),
          items: const [
            DropdownMenuItem(value: 'midnight', child: Text('Полночь')),
            DropdownMenuItem(value: 'ocean', child: Text('Океан')),
            DropdownMenuItem(value: 'aurora', child: Text('Северное сияние')),
            DropdownMenuItem(value: 'sunset', child: Text('Закат')),
          ], onChanged: saving ? null : (v) { if (v != null) setState(() => theme = v); }),
        TextField(controller: accent, decoration: const InputDecoration(labelText: 'Акцентный цвет (#RRGGBB)')),
        DropdownButtonFormField<String>(value: visibility, decoration: const InputDecoration(labelText: 'Кто видит комнату'),
          items: const [
            DropdownMenuItem(value: 'private', child: Text('Только я')),
            DropdownMenuItem(value: 'public', child: Text('Публичная по ссылке')),
          ], onChanged: saving ? null : (v) { if (v != null) setState(() => visibility = v); }),
        const SizedBox(height: 18),
        const Text('Карточки комнаты', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
        for (var i = 0; i < 4; i++) Card(child: Padding(padding: const EdgeInsets.all(12), child: Column(children: [
          TextField(controller: pinEmojis[i], maxLength: 4, decoration: const InputDecoration(labelText: 'Символ')),
          TextField(controller: pinTitles[i], maxLength: 36, decoration: const InputDecoration(labelText: 'Название карточки')),
          TextField(controller: pinDetails[i], maxLength: 90, decoration: const InputDecoration(labelText: 'Описание')),
        ]))),
        const SizedBox(height: 12),
        FilledButton.icon(onPressed: saving ? null : save, icon: const Icon(Icons.save), label: Text(saving ? 'Сохраняем…' : 'Сохранить комнату')),
      ]),
  );
}


class KhramMediaPicker extends StatefulWidget {
  const KhramMediaPicker({super.key});
  @override
  State<KhramMediaPicker> createState() => _KhramMediaPickerState();
}

class _KhramMediaPickerState extends State<KhramMediaPicker> {
  int tab = 0;
  bool loading = false;
  String? error;
  String apiKey = '';
  final query = TextEditingController();
  final stickerName = TextEditingController();
  List<Map<String, dynamic>> gifs = [], stickers = [];

  @override
  void initState() { super.initState(); loadGifs(''); loadStickers(); }

  Future<String> getGiphyKey() async {
    if (apiKey.isNotEmpty) return apiKey;
    final result = await Api.get('/api/gif/config', auth: true);
    if (result['enabled'] != true || result['apiKey'] == null) throw Exception(result['error'] ?? 'Каталог GIF не настроен.');
    apiKey = result['apiKey'].toString();
    return apiKey;
  }

  Future<void> loadGifs(String search) async {
    setState(() { loading = true; error = null; });
    try {
      final key = await getGiphyKey();
      final endpoint = search.trim().isEmpty ? '/v1/gifs/trending' : '/v1/gifs/search';
      final uri = Uri.https('api.giphy.com', endpoint, {
        'api_key': key, 'rating': 'g', 'lang': 'ru', 'limit': '24',
        if (search.trim().isNotEmpty) 'q': search.trim().substring(0, search.trim().length > 50 ? 50 : search.trim().length),
      });
      final response = await http.get(uri, headers: {'Accept': 'application/json'}).timeout(const Duration(seconds: 20));
      final payload = jsonDecode(response.body) as Map;
      if (response.statusCode < 200 || response.statusCode >= 300) throw Exception('GIPHY временно недоступен.');
      gifs = (payload['data'] as List? ?? const []).whereType<Map>().map((item) {
        final images = item['images'] as Map? ?? {};
        final preview = images['fixed_width_small'] as Map? ?? images['preview_gif'] as Map? ?? {};
        final original = images['original'] as Map? ?? images['downsized'] as Map? ?? {};
        return <String, dynamic>{
          'id': item['id']?.toString() ?? '',
          'preview': preview['url']?.toString() ?? '',
          'url': original['url']?.toString() ?? '',
        };
      }).where((item) => item['preview'].toString().startsWith('https://media') && item['url'].toString().startsWith('https://media')).toList();
      if (mounted) setState(() => loading = false);
    } catch (e) { if (mounted) setState(() { error = e.toString().replaceFirst('Exception: ', ''); loading = false; }); }
  }

  Future<void> loadStickers() async {
    try {
      final result = await Api.get('/api/stickers', auth: true);
      stickers = (result['stickers'] as List? ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
      if (mounted) setState(() {});
    } catch (e) { if (mounted) setState(() => error = e.toString().replaceFirst('Exception: ', '')); }
  }

  Future<void> addSticker() async {
    try {
      final picked = await FilePicker.platform.pickFiles(type: FileType.image, withData: true);
      if (picked == null || picked.files.isEmpty) return;
      final file = picked.files.single;
      final bytes = file.bytes;
      final ext = (file.extension ?? '').toLowerCase();
      final mime = switch (ext) { 'png' => 'image/png', 'jpg' || 'jpeg' => 'image/jpeg', 'gif' => 'image/gif', 'webp' => 'image/webp', _ => '' };
      if (bytes == null || bytes.isEmpty || mime.isEmpty || bytes.length > 512 * 1024) {
        throw Exception('Нужен PNG, JPG, GIF или WebP размером до 512 КБ.');
      }
      await Api.uploadSticker(stickerName.text.trim().isEmpty ? 'Мой стикер' : stickerName.text.trim(), file.name, mime, bytes);
      stickerName.clear();
      await loadStickers();
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Стикер добавлен')));
    } catch (e) { if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', '')))); }
  }

  void chooseGif(Map<String, dynamic> item) {
    Navigator.pop(context, {'type': 'gif', 'content': item['url'], 'fileName': 'GIF', 'fileType': 'image/gif', 'fileSize': 0});
  }

  void chooseSticker(Map<String, dynamic> item) {
    final path = item['imageUrl']?.toString() ?? '';
    Navigator.pop(context, {'type': 'file', 'content': apiBase + path, 'fileName': item['name']?.toString() ?? 'Стикер',
      'fileType': item['mimeType']?.toString() ?? 'image/png', 'fileSize': 0, 'isSticker': true});
  }

  Future<void> deleteSticker(String id) async {
    try { await Api.delete('/api/stickers/${Uri.encodeComponent(id)}', auth: true); await loadStickers(); }
    catch (e) { if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', '')))); }
  }

  @override
  void dispose() { query.dispose(); stickerName.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('GIF и стикеры')),
    body: Column(children: [
      Padding(padding: const EdgeInsets.all(8), child: SegmentedButton<int>(
        segments: const [ButtonSegment(value: 0, label: Text('GIF')), ButtonSegment(value: 1, label: Text('Мои стикеры'))],
        selected: {tab}, onSelectionChanged: (v) { setState(() => tab = v.first); if (tab == 0 && gifs.isEmpty) loadGifs(''); if (tab == 1) loadStickers(); },
      )),
      if (tab == 0) Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: Row(children: [
        Expanded(child: TextField(controller: query, decoration: const InputDecoration(hintText: 'Найти GIF…'), onSubmitted: loadGifs)),
        IconButton(onPressed: () => loadGifs(query.text), icon: const Icon(Icons.search)),
      ])),
      if (tab == 1) Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: Row(children: [
        Expanded(child: TextField(controller: stickerName, maxLength: 40, decoration: const InputDecoration(hintText: 'Название нового стикера'))),
        IconButton(onPressed: addSticker, icon: const Icon(Icons.add_photo_alternate)),
      ])),
      if (loading) const LinearProgressIndicator(),
      if (error != null) Padding(padding: const EdgeInsets.all(10), child: Text(error!, style: const TextStyle(color: Colors.redAccent))),
      Expanded(child: tab == 0
        ? GridView.builder(padding: const EdgeInsets.all(10), gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 3, crossAxisSpacing: 8, mainAxisSpacing: 8),
            itemCount: gifs.length, itemBuilder: (_, i) => InkWell(onTap: () => chooseGif(gifs[i]), child: Image.network(gifs[i]['preview'].toString(), fit: BoxFit.cover)))
        : GridView.builder(padding: const EdgeInsets.all(10), gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 3, crossAxisSpacing: 8, mainAxisSpacing: 8),
            itemCount: stickers.length, itemBuilder: (_, i) {
              final sticker = stickers[i];
              final url = apiBase + (sticker['imageUrl']?.toString() ?? '');
              return GestureDetector(onTap: () => chooseSticker(sticker), onLongPress: () => deleteSticker(sticker['id'].toString()),
                child: Image.network(url, fit: BoxFit.contain, errorBuilder: (_, __, ___) => const Icon(Icons.broken_image)));
            })),
    ]),
  );
}
), '')}/room.html')
          .replace(queryParameters: {'uid': uid}).toString();
      await Clipboard.setData(ClipboardData(text: link));
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Ссылка на комнату скопирована')),
      );
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
      );
    }
  }

  @override
  void dispose() {
    emoji.dispose(); headline.dispose(); about.dispose(); accent.dispose();
    for (final c in [...pinTitles, ...pinDetails, ...pinEmojis]) { c.dispose(); }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Личная комната'), actions: [IconButton(onPressed: load, icon: const Icon(Icons.refresh))]),
    body: loading ? const Center(child: CircularProgressIndicator())
      : error != null ? Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(error!, textAlign: TextAlign.center)))
      : ListView(padding: const EdgeInsets.all(18), children: [
        const Text('Твоё пространство в ХРАМе', style: TextStyle(fontSize: 21, fontWeight: FontWeight.bold)),
        const SizedBox(height: 12),
        TextField(controller: emoji, maxLength: 4, decoration: const InputDecoration(labelText: 'Символ комнаты')),
        TextField(controller: headline, maxLength: 48, decoration: const InputDecoration(labelText: 'Заголовок')),
        TextField(controller: about, maxLength: 280, maxLines: 3, decoration: const InputDecoration(labelText: 'О себе')),
        const SizedBox(height: 8),
        DropdownButtonFormField<String>(value: theme, decoration: const InputDecoration(labelText: 'Оформление'),
          items: const [
            DropdownMenuItem(value: 'midnight', child: Text('Полночь')),
            DropdownMenuItem(value: 'ocean', child: Text('Океан')),
            DropdownMenuItem(value: 'aurora', child: Text('Северное сияние')),
            DropdownMenuItem(value: 'sunset', child: Text('Закат')),
          ], onChanged: saving ? null : (v) { if (v != null) setState(() => theme = v); }),
        TextField(controller: accent, decoration: const InputDecoration(labelText: 'Акцентный цвет (#RRGGBB)')),
        DropdownButtonFormField<String>(value: visibility, decoration: const InputDecoration(labelText: 'Кто видит комнату'),
          items: const [
            DropdownMenuItem(value: 'private', child: Text('Только я')),
            DropdownMenuItem(value: 'public', child: Text('Публичная по ссылке')),
          ], onChanged: saving ? null : (v) { if (v != null) setState(() => visibility = v); }),
        const SizedBox(height: 18),
        const Text('Карточки комнаты', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
        for (var i = 0; i < 4; i++) Card(child: Padding(padding: const EdgeInsets.all(12), child: Column(children: [
          TextField(controller: pinEmojis[i], maxLength: 4, decoration: const InputDecoration(labelText: 'Символ')),
          TextField(controller: pinTitles[i], maxLength: 36, decoration: const InputDecoration(labelText: 'Название карточки')),
          TextField(controller: pinDetails[i], maxLength: 90, decoration: const InputDecoration(labelText: 'Описание')),
        ]))),
        const SizedBox(height: 12),
        FilledButton.icon(onPressed: saving ? null : save, icon: const Icon(Icons.save), label: Text(saving ? 'Сохраняем…' : 'Сохранить комнату')),
      ]),
  );
}


class KhramMediaPicker extends StatefulWidget {
  const KhramMediaPicker({super.key});
  @override
  State<KhramMediaPicker> createState() => _KhramMediaPickerState();
}

class _KhramMediaPickerState extends State<KhramMediaPicker> {
  int tab = 0;
  bool loading = false;
  String? error;
  String apiKey = '';
  final query = TextEditingController();
  final stickerName = TextEditingController();
  List<Map<String, dynamic>> gifs = [], stickers = [];

  @override
  void initState() { super.initState(); loadGifs(''); loadStickers(); }

  Future<String> getGiphyKey() async {
    if (apiKey.isNotEmpty) return apiKey;
    final result = await Api.get('/api/gif/config', auth: true);
    if (result['enabled'] != true || result['apiKey'] == null) throw Exception(result['error'] ?? 'Каталог GIF не настроен.');
    apiKey = result['apiKey'].toString();
    return apiKey;
  }

  Future<void> loadGifs(String search) async {
    setState(() { loading = true; error = null; });
    try {
      final key = await getGiphyKey();
      final endpoint = search.trim().isEmpty ? '/v1/gifs/trending' : '/v1/gifs/search';
      final uri = Uri.https('api.giphy.com', endpoint, {
        'api_key': key, 'rating': 'g', 'lang': 'ru', 'limit': '24',
        if (search.trim().isNotEmpty) 'q': search.trim().substring(0, search.trim().length > 50 ? 50 : search.trim().length),
      });
      final response = await http.get(uri, headers: {'Accept': 'application/json'}).timeout(const Duration(seconds: 20));
      final payload = jsonDecode(response.body) as Map;
      if (response.statusCode < 200 || response.statusCode >= 300) throw Exception('GIPHY временно недоступен.');
      gifs = (payload['data'] as List? ?? const []).whereType<Map>().map((item) {
        final images = item['images'] as Map? ?? {};
        final preview = images['fixed_width_small'] as Map? ?? images['preview_gif'] as Map? ?? {};
        final original = images['original'] as Map? ?? images['downsized'] as Map? ?? {};
        return <String, dynamic>{
          'id': item['id']?.toString() ?? '',
          'preview': preview['url']?.toString() ?? '',
          'url': original['url']?.toString() ?? '',
        };
      }).where((item) => item['preview'].toString().startsWith('https://media') && item['url'].toString().startsWith('https://media')).toList();
      if (mounted) setState(() => loading = false);
    } catch (e) { if (mounted) setState(() { error = e.toString().replaceFirst('Exception: ', ''); loading = false; }); }
  }

  Future<void> loadStickers() async {
    try {
      final result = await Api.get('/api/stickers', auth: true);
      stickers = (result['stickers'] as List? ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
      if (mounted) setState(() {});
    } catch (e) { if (mounted) setState(() => error = e.toString().replaceFirst('Exception: ', '')); }
  }

  Future<void> addSticker() async {
    try {
      final picked = await FilePicker.platform.pickFiles(type: FileType.image, withData: true);
      if (picked == null || picked.files.isEmpty) return;
      final file = picked.files.single;
      final bytes = file.bytes;
      final ext = (file.extension ?? '').toLowerCase();
      final mime = switch (ext) { 'png' => 'image/png', 'jpg' || 'jpeg' => 'image/jpeg', 'gif' => 'image/gif', 'webp' => 'image/webp', _ => '' };
      if (bytes == null || bytes.isEmpty || mime.isEmpty || bytes.length > 512 * 1024) {
        throw Exception('Нужен PNG, JPG, GIF или WebP размером до 512 КБ.');
      }
      await Api.uploadSticker(stickerName.text.trim().isEmpty ? 'Мой стикер' : stickerName.text.trim(), file.name, mime, bytes);
      stickerName.clear();
      await loadStickers();
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Стикер добавлен')));
    } catch (e) { if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', '')))); }
  }

  void chooseGif(Map<String, dynamic> item) {
    Navigator.pop(context, {'type': 'gif', 'content': item['url'], 'fileName': 'GIF', 'fileType': 'image/gif', 'fileSize': 0});
  }

  void chooseSticker(Map<String, dynamic> item) {
    final path = item['imageUrl']?.toString() ?? '';
    Navigator.pop(context, {'type': 'file', 'content': apiBase + path, 'fileName': item['name']?.toString() ?? 'Стикер',
      'fileType': item['mimeType']?.toString() ?? 'image/png', 'fileSize': 0, 'isSticker': true});
  }

  Future<void> deleteSticker(String id) async {
    try { await Api.delete('/api/stickers/${Uri.encodeComponent(id)}', auth: true); await loadStickers(); }
    catch (e) { if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', '')))); }
  }

  @override
  void dispose() { query.dispose(); stickerName.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('GIF и стикеры')),
    body: Column(children: [
      Padding(padding: const EdgeInsets.all(8), child: SegmentedButton<int>(
        segments: const [ButtonSegment(value: 0, label: Text('GIF')), ButtonSegment(value: 1, label: Text('Мои стикеры'))],
        selected: {tab}, onSelectionChanged: (v) { setState(() => tab = v.first); if (tab == 0 && gifs.isEmpty) loadGifs(''); if (tab == 1) loadStickers(); },
      )),
      if (tab == 0) Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: Row(children: [
        Expanded(child: TextField(controller: query, decoration: const InputDecoration(hintText: 'Найти GIF…'), onSubmitted: loadGifs)),
        IconButton(onPressed: () => loadGifs(query.text), icon: const Icon(Icons.search)),
      ])),
      if (tab == 1) Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: Row(children: [
        Expanded(child: TextField(controller: stickerName, maxLength: 40, decoration: const InputDecoration(hintText: 'Название нового стикера'))),
        IconButton(onPressed: addSticker, icon: const Icon(Icons.add_photo_alternate)),
      ])),
      if (loading) const LinearProgressIndicator(),
      if (error != null) Padding(padding: const EdgeInsets.all(10), child: Text(error!, style: const TextStyle(color: Colors.redAccent))),
      Expanded(child: tab == 0
        ? GridView.builder(padding: const EdgeInsets.all(10), gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 3, crossAxisSpacing: 8, mainAxisSpacing: 8),
            itemCount: gifs.length, itemBuilder: (_, i) => InkWell(onTap: () => chooseGif(gifs[i]), child: Image.network(gifs[i]['preview'].toString(), fit: BoxFit.cover)))
        : GridView.builder(padding: const EdgeInsets.all(10), gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 3, crossAxisSpacing: 8, mainAxisSpacing: 8),
            itemCount: stickers.length, itemBuilder: (_, i) {
              final sticker = stickers[i];
              final url = apiBase + (sticker['imageUrl']?.toString() ?? '');
              return GestureDetector(onTap: () => chooseSticker(sticker), onLongPress: () => deleteSticker(sticker['id'].toString()),
                child: Image.network(url, fit: BoxFit.contain, errorBuilder: (_, __, ___) => const Icon(Icons.broken_image)));
            })),
    ]),
  );
}
