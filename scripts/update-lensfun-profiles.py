"""Convert Lensfun XML distortion data into the offline editor catalogue.

Usage: python update-lensfun-profiles.py PATH_TO_LENSFUN_REPOSITORY OUTPUT_JSON
The resulting data remains subject to Lensfun's CC BY-SA 3.0 licence.
"""
import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path


def name(element, tag):
    entry = next((child for child in element.findall(tag) if not child.get('lang')), None)
    return (entry.text or '').strip() if entry is not None else ''


def display_name(maker, model):
    return model if model.casefold().startswith(maker.casefold()) else f'{maker} {model}'


def aliases(element):
    return ' '.join((item.text or '').strip() for tag in ('maker', 'model') for item in element.findall(tag))


def model_names(element):
    return list(dict.fromkeys((item.text or '').strip() for item in element.findall('model') if item.text))


def camera_display(element, maker, model):
    english = next((child.text for child in element.findall('model') if child.get('lang') == 'en' and child.text), model)
    display = display_name(maker, english.strip())
    canonical = display_name(maker, model)
    return display if display.casefold() == canonical.casefold() else f'{display} ({model})'


def parse_ratio(value):
    if ':' in value:
        left, right = value.split(':', 1)
        return float(left) / float(right)
    return float(value)


source = Path(sys.argv[1])
destination = Path(sys.argv[2])
cameras, lenses, mounts = [], [], {}
for path in sorted((source / 'data' / 'db').glob('*.xml')):
    root = ET.parse(path).getroot()
    for mount in root.findall('mount'):
        mounts[name(mount, 'name')] = [item.text for item in mount.findall('compat')]
    for camera in root.findall('camera'):
        maker, model = name(camera, 'maker'), name(camera, 'model')
        crop = camera.findtext('cropfactor')
        mount = camera.findtext('mount')
        if maker and model and crop and mount:
            cameras.append({'label': display_name(maker, model), 'display': camera_display(camera, maker, model), 'maker': maker, 'models': model_names(camera), 'variant': camera.findtext('variant', ''),
                            'search': aliases(camera), 'mount': mount, 'crop': float(crop)})
    for lens in root.findall('lens'):
        maker, model = name(lens, 'maker'), name(lens, 'model')
        crop = lens.findtext('cropfactor')
        entries = lens.findall('./calibration/distortion')
        if not (maker and model and crop and entries):
            continue
        model_type = entries[0].get('model')
        if model_type not in {'poly3', 'poly5', 'ptlens'}:
            continue
        terms = {'poly3': ['k1'], 'poly5': ['k1', 'k2'], 'ptlens': ['a', 'b', 'c']}[model_type]
        samples = [
            {'focal': float(item.get('focal')), 'terms': [float(item.get(term, '0')) for term in terms]}
            for item in entries if item.get('model') == model_type
        ]
        samples.sort(key=lambda item: item['focal'])
        lenses.append({
            'label': display_name(maker, model),
            'maker': maker,
            'models': model_names(lens),
            'search': aliases(lens),
            'mounts': [item.text for item in lens.findall('mount')],
            'crop': float(crop),
            'aspect': parse_ratio(lens.findtext('aspect-ratio', '3:2')),
            'model': model_type,
            'samples': samples,
        })

cameras = list({(item['label'], item['variant'], item['mount'], item['crop']): item for item in cameras}.values())
cameras.sort(key=lambda item: item['label'].casefold())
lenses.sort(key=lambda item: item['label'].casefold())
database = {'cameras': cameras, 'lenses': lenses, 'mounts': mounts}
destination.parent.mkdir(parents=True, exist_ok=True)
destination.write_text(json.dumps(database, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
print(f"Generated {len(cameras)} cameras and {len(lenses)} lens profiles")
