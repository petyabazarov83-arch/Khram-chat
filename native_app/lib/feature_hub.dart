import 'package:flutter/material.dart';
import 'main.dart' show Api;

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
        if (game['status'] == 'finished') Text('Индекс правильного ответа: ${game['correctIndex'] ?? '—'}'),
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
        )),
    ]);
  }
}
