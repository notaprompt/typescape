/* Shared by the hosted Playroom and its offline page. */
globalThis.PlayroomReview = (() => {
  'use strict';
  const engineRevision = 'playroom-2';
  const maxPacketBytes = 16 * 1024;
  const studyFormat = 'typescape-playroom-study';
  const reviewFormat = 'typescape-playroom-review';
  const modes = ['football', 'ink', 'rally'];
  const reviewKinds = ['bug', 'wish', 'design', 'approved'];
  const envelope = ['format', 'version', 'engineRevision', 'study'];

  function requireFields(value, fields, label) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw Error(`Expected a Playroom ${label} object.`);
    }
    const prototype = Object.getPrototypeOf(value);
    const plain = prototype === null || Object.getPrototypeOf(prototype) === null;
    if (!plain || Reflect.ownKeys(value).length !== fields.length || !fields.every(field => {
      const property = Object.getOwnPropertyDescriptor(value, field);
      return property?.enumerable && Object.hasOwn(property, 'value');
    })) throw Error(`The Playroom ${label} contains missing or unsupported fields.`);
  }

  function normalizeStudy(value) {
    requireFields(value, ['title', 'mode', 'ink', 'pace'], 'study');
    const { title, mode, ink, pace } = value;
    if (typeof title !== 'string' || title.length > 80 || !title.trim() || /[\u0000-\u001f\u007f]/.test(title)) {
      throw Error('Use a single-line study title of 1 to 80 characters.');
    }
    if (!modes.includes(mode)) throw Error('Choose football, ink, or rally.');
    if (typeof ink !== 'string' || ink.length !== 7 || !/^#[0-9a-f]{6}$/i.test(ink)) {
      throw Error('Use a six-digit hex ink color.');
    }
    if (!Number.isFinite(pace) || pace < .5 || pace > 2) throw Error('Choose a pace between 0.5 and 2.');
    return { title: title.trim(), mode, ink: ink.toLowerCase(), pace };
  }

  function normalizeFeedback(kind, note) {
    if (!reviewKinds.includes(kind)) throw Error('Choose bug, wish, design, or approved.');
    if (typeof note !== 'string' || note.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(note)) {
      throw Error('Use a plain-text review note of up to 2,000 characters.');
    }
    return { kind, note: note.replace(/\r\n?/g, '\n').trim() };
  }

  function makeStudy(value) {
    return { format: studyFormat, version: 1, engineRevision, study: normalizeStudy(value) };
  }

  function makeReview(study, feedback) {
    requireFields(feedback, ['kind', 'note'], 'feedback');
    return {
      format: reviewFormat, version: 1, engineRevision, createdAt: new Date().toISOString(),
      study: normalizeStudy(study), ...normalizeFeedback(feedback.kind, feedback.note),
    };
  }

  function readPacket(value, format, fields) {
    let packet = value;
    if (typeof packet === 'string') {
      if (packet.length > maxPacketBytes || new TextEncoder().encode(packet).length > maxPacketBytes) {
        throw Error('This Playroom file is too large.');
      }
      try { packet = JSON.parse(packet); }
      catch { throw Error('The Playroom file contains unreadable JSON.'); }
    }
    requireFields(packet, fields, 'file');
    if (packet.format !== format || packet.version !== 1) throw Error('Unsupported Playroom file format or version.');
    const previousOfficial = engineRevision === 'playroom-2' && packet.engineRevision === 'playroom-1';
    if (packet.engineRevision !== engineRevision && !previousOfficial) throw Error('This file uses a different Playroom engine revision.');
    return packet;
  }

  function readStudy(packet) {
    return normalizeStudy(readPacket(packet, studyFormat, envelope).study);
  }

  function readReview(value) {
    const packet = readPacket(value, reviewFormat, [...envelope, 'createdAt', 'kind', 'note']);
    const stamp = packet.createdAt;
    if (typeof stamp !== 'string' || stamp.length !== 24 || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(stamp)
        || !Number.isFinite(Date.parse(stamp)) || new Date(stamp).toISOString() !== stamp) {
      throw Error('The review needs a valid UTC creation date.');
    }
    return { study: normalizeStudy(packet.study), ...normalizeFeedback(packet.kind, packet.note) };
  }

  return Object.freeze({ engineRevision, maxPacketBytes, normalizeStudy, makeStudy, readStudy, makeReview, readReview });
})();
