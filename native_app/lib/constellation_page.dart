import 'dart:math' as math;
import 'package:flutter/material.dart';

class KhramConstellationPage extends StatelessWidget {
  const KhramConstellationPage({
    super.key,
    required this.contacts,
    required this.groups,
    required this.onOpenChat,
  });

  final List<Map<String, dynamic>> contacts;
  final List<Map<String, dynamic>> groups;
  final ValueChanged<Map<String, dynamic>> onOpenChat;

  @override
  Widget build(BuildContext context) {
    final nodes = <Map<String, dynamic>>[
      ...contacts.where((item) => item['uid'] != null && item['uid'] != 'bot-assistant').map((item) => {
        'id': item['uid'].toString(),
        'name': (item['name'] ?? 'Контакт').toString(),
        'isGroup': false,
      }),
      ...groups.where((item) => item['id'] != null).map((item) => {
        'id': item['id'].toString(),
        'name': (item['name'] ?? 'Группа').toString(),
        'isGroup': true,
      }),
    ].take(24).toList();

    return Scaffold(
      appBar: AppBar(title: const Text('Созвездие ХРАМА')),
      body: nodes.isEmpty
          ? const Center(
              child: Padding(
                padding: EdgeInsets.all(28),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.auto_awesome, size: 56, color: Colors.amber),
                    SizedBox(height: 14),
                    Text('Созвездие пока пустое', style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold)),
                    SizedBox(height: 8),
                    Text('Добавь контакты или создай группу — они появятся на карте.',
                      textAlign: TextAlign.center, style: TextStyle(color: Colors.white60)),
                  ],
                ),
              ),
            )
          : LayoutBuilder(builder: (context, constraints) {
              final width = constraints.maxWidth;
              final height = math.min(520.0, math.max(340.0, constraints.maxHeight - 24));
              return Center(
                child: SizedBox(
                  width: math.min(width, 760),
                  height: height,
                  child: Column(
                    children: [
                      const Padding(
                        padding: EdgeInsets.fromLTRB(18, 12, 18, 8),
                        child: Text('Твоя карта контактов и групп. Геолокация не используется.',
                          textAlign: TextAlign.center, style: TextStyle(color: Colors.white60)),
                      ),
                      Expanded(
                        child: GridView.builder(
                          padding: const EdgeInsets.all(16),
                          gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                            crossAxisCount: width >= 600 ? 3 : 2,
                            crossAxisSpacing: 12,
                            mainAxisSpacing: 12,
                            childAspectRatio: 1.45,
                          ),
                          itemCount: nodes.length,
                          itemBuilder: (context, index) {
                            final node = nodes[index];
                            final isGroup = node['isGroup'] == true;
                            return Card(
                              clipBehavior: Clip.antiAlias,
                              child: InkWell(
                                onTap: () => onOpenChat({
                                  'id': node['id'],
                                  'name': node['name'],
                                  'isGroup': isGroup,
                                }),
                                child: Padding(
                                  padding: const EdgeInsets.all(12),
                                  child: Column(
                                    mainAxisAlignment: MainAxisAlignment.center,
                                    children: [
                                      Icon(isGroup ? Icons.groups_2 : Icons.star,
                                        size: 32, color: isGroup ? Colors.lightBlueAccent : Colors.amber),
                                      const SizedBox(height: 8),
                                      Text(node['name'].toString(), maxLines: 2,
                                        overflow: TextOverflow.ellipsis, textAlign: TextAlign.center,
                                        style: const TextStyle(fontWeight: FontWeight.w600)),
                                      const SizedBox(height: 4),
                                      Text(isGroup ? 'Группа' : 'Контакт',
                                        style: const TextStyle(fontSize: 11, color: Colors.white54)),
                                    ],
                                  ),
                                ),
                              ),
                            );
                          },
                        ),
                      ),
                    ],
                  ),
                ),
              );
            }),
    );
  }
}
